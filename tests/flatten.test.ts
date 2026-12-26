import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Command } from '../lib/backend.ts';
import { createConsole } from '../lib/console.ts';
import { parsePage } from '../lib/model.ts';

test('preview simulates replacements across pages and keeps skipped branches without writes', async () => {
  const shell = createConsole(async <T>(cmd: Command) => {
    assert.equal(cmd.type, 'explorer:list');
    const { cid, offset } = cmd;
    const data =
      cid === '0'
        ? [
            { cid: '3', n: 'z' },
            { cid: '1', n: 'a' },
          ]
        : cid === '1'
          ? [{ cid: '2', n: 'nested' }]
          : [{ fid: cid + '0', n: 'x' }];
    const ids =
      cid === '2' ? ['0', '1', '2'] : cid === '0' ? ['0'] : ['0', cid];
    return parsePage({
      state: true,
      data: data.slice(offset, offset + 1),
      count: data.length,
      path: ids.map((cid) => ({ cid, name: cid })),
    }) as T;
  });
  const plan = await shell.flatten({
    dryRun: true,
    overwrite: true,
    raw: true,
  });
  assert.deepEqual(
    plan.actions.map((a) => [a.action, a.path]),
    [
      ['move', '/a/nested/x'],
      ['overwrite', '/z/x'],
      ['remove', '/a/nested'],
      ['remove', '/a'],
      ['remove', '/z'],
    ],
  );
  assert.equal(plan.actions[1]?.replacedId, '20');
  const safe = await shell.flatten('/', { dryRun: true, raw: true });
  assert.equal(safe.skipped, 1);
  assert.equal(safe.removed, 2);
  assert.equal(safe.overwritten, 0);
});

test('a new file appearing after the scan prevents directory cleanup', async () => {
  let reads = 0;
  const shell = createConsole(async <T>(cmd: Command) => {
    assert.equal(cmd.type, 'explorer:list');
    const data =
      cmd.cid === '0'
        ? [{ cid: '1', n: 'a' }]
        : reads++ === 0
          ? []
          : [{ fid: '2', n: 'new' }];
    return parsePage({
      state: true,
      data,
      path: [{ cid: cmd.cid, name: 'a' }],
    }) as T;
  });
  const result = await shell.flatten({ raw: true });
  assert.equal(result.removed, 0);
  assert.equal(result.failed, 1);
  assert.match(result.actions[0]?.reason ?? '', /no longer empty/);
});

test('lost move response after commit preserves both versions and reports the backup', async () => {
  let oldName = 'x.txt';
  let moved = false;
  const writes: string[] = [];
  const shell = createConsole(async <T>(cmd: Command) => {
    if (cmd.type === 'drive') {
      writes.push(cmd.action);
      if (cmd.action === 'renames') {
        oldName = cmd.items[0]!.name;
        return true as T;
      }
      if (cmd.action === 'move') {
        moved = true;
        throw Error('Disconnected');
      }
    }
    assert.equal(cmd.type, 'explorer:list');
    const source = { fid: '3', n: 'x.txt' };
    const data =
      cmd.cid === '0'
        ? [
            { cid: '1', n: 'a' },
            { fid: '2', n: oldName },
            ...(moved ? [source] : []),
          ]
        : moved
          ? []
          : [source];
    return parsePage({
      state: true,
      data,
      path: [{ cid: cmd.cid, name: 'a' }],
    }) as T;
  });
  const result = await shell.flatten({ overwrite: true, raw: true });
  assert.deepEqual(writes, ['renames', 'move']);
  assert.equal(result.failed, 1);
  assert.equal(result.removed, 0);
  assert.match(
    result.actions[0]?.reason ?? '',
    /Disconnected.*Gallery-backup-/,
  );
});

test('flatten preview reads 1151 files in two child pages', async () => {
  const files = Array.from({ length: 1151 }, (_, i) => ({
    fid: String(i + 2),
    n: String(i),
  }));
  const calls: string[] = [];
  const shell = createConsole(async <T>(cmd: Command) => {
    assert.equal(cmd.type, 'explorer:list');
    const { cid, offset, limit } = cmd;
    calls.push(cid + '/' + offset);
    const data = cid === '0' ? [{ cid: '1', n: 'sub' }] : files;
    return parsePage({
      state: true,
      path: [{ cid, name: cid }],
      data: data.slice(offset, offset + limit),
      count: data.length,
    }) as T;
  });
  const plan = await shell.flatten({ dryRun: true, raw: true });
  assert.equal(plan.moved, files.length);
  assert.deepEqual(calls, ['0/0', '1/0', '1/1150']);
});

test('typed flatten requires explicit consent and never recycles after a lost batch response', async () => {
  const calls: string[] = [];
  let failQuery = true;
  let moved = false;
  const files = [
    { fid: '5', cid: '2', n: 'c.mp4' },
    { fid: '4', cid: '2', n: 'b.jpg' },
    { fid: '3', cid: '1', n: 'a.jpg' },
  ];
  const shell = createConsole(async <T>(cmd: Command) => {
    if (cmd.type === 'drive') {
      if (cmd.action === 'byType') {
        calls.push(cmd.kind + cmd.offset);
        if (failQuery && cmd.kind === 'image' && cmd.offset === 1)
          throw Error('Page unavailable');
        // One file overlaps the two paginated result sets.
        const start = (cmd.kind === 'video' ? 0 : 1) + cmd.offset;
        return parsePage({
          state: true,
          count: 2,
          data: files.slice(start, start + 1),
        }) as T;
      }
      assert.equal(cmd.action, 'move');
      calls.push(cmd.action);
      assert.deepEqual(cmd.id, ['3', '4', '5']);
      moved = true;
      throw Error('Disconnected');
    }
    assert.equal(cmd.type, 'explorer:list');
    assert.equal(cmd.cid, '0');
    calls.push('list');
    return parsePage({
      state: true,
      data: [
        { cid: '1', pid: '0', n: 'sub' },
        ...(moved ? files.map((f) => ({ ...f, cid: '0' })) : []),
      ],
    }) as T;
  });
  for (const invalid of [
    { type: 'image' },
    { types: [] },
    { types: 'image' },
    { types: ['video', 'audio'] },
    { types: [null] },
  ]) {
    await assert.rejects(
      shell.flatten({ ...invalid, discardOthers: true } as never),
      /types array/,
    );
  }
  await assert.rejects(shell.flatten({ types: ['image'] }));
  await assert.rejects(shell.flatten({ discardOthers: true }));
  assert.deepEqual(calls, []);
  const options = {
    types: ['video', 'image', 'video'],
    discardOthers: true,
    raw: true,
  } as const;
  const reads = ['list', 'video0', 'video1', 'image0', 'image1'];
  await assert.rejects(shell.flatten(options), /Page unavailable/);
  assert.deepEqual(calls, reads);
  failQuery = false;
  calls.length = 0;
  const result = await shell.flatten(options);
  assert.ok(moved);
  assert.equal(result.failed, 3);
  assert.equal(result.removed, 0);
  assert.deepEqual(calls, [...reads, 'move']);
});

test('typed flatten skips unrelated names and blocks cleanup on partial success', async () => {
  const sub = { cid: '1', pid: '0', n: 'sub' };
  const unrelated = { fid: '2', cid: '0', n: 'clip.mp4' };
  const file = { fid: '3', cid: '1', n: 'clip.mp4' };
  const writes: string[] = [];
  let conflict = true;
  const shell = createConsole(async <T>(cmd: Command) => {
    if (cmd.type === 'drive') {
      if (cmd.action === 'byType')
        return parsePage({ state: true, data: [file] }) as T;
      writes.push(cmd.action);
      return true as T;
    }
    assert.equal(cmd.type, 'explorer:list');
    assert.equal(cmd.cid, '0');
    return parsePage({
      state: true,
      data: conflict ? [sub, unrelated] : [sub],
    }) as T;
  });
  const options = {
    types: ['video'],
    discardOthers: true,
    overwrite: true,
    raw: true,
  } as const;
  const skipped = await shell.flatten(options);
  assert.equal(skipped.skipped, 1);
  assert.equal(skipped.removed, 0);
  assert.deepEqual(writes, []);
  conflict = false;
  const partial = await shell.flatten(options);
  assert.equal(partial.failed, 1);
  assert.equal(partial.removed, 0);
  assert.deepEqual(writes, ['move']);
});
