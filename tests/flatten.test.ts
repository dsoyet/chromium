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
