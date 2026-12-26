import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConsole } from '../lib/console.ts';
import { batchWrites } from '../lib/batch.ts';
import {
  AccessLimit,
  batchSize,
  drive,
  type DriveCommand,
} from '../lib/drive.ts';
import type { Command } from '../lib/backend.ts';
import { parsePage } from '../lib/model.ts';

test('batch forms keep full IDs and bound size without sending invalid batches', async () => {
  const forms: Record<string, string>[] = [];
  const request: typeof fetch = async (_url, init) => {
    forms.push(Object.fromEntries(init?.body as URLSearchParams));
    return Response.json({ state: true });
  };
  const id = ['9007199254740993', '13'];
  for (const action of ['copy', 'move'] as const)
    await drive({ type: 'drive', action, id, cid: '0' }, request);
  await drive({ type: 'drive', action: 'trash', cid: '0', id }, request);
  await drive(
    {
      type: 'drive',
      action: 'renames',
      items: id.map((id) => ({ id, name: id + '.txt' })),
    },
    request,
  );
  const fields = { 'fid[0]': id[0], 'fid[1]': id[1] };
  assert.deepEqual(forms[0], { ...fields, pid: '0', format: 'json' });
  assert.deepEqual(
    Object.keys(JSON.parse(forms[1]!.conflict_policy!)).sort(),
    [...id].sort(),
  );
  assert.deepEqual(forms[2], {
    ...fields,
    pid: '0',
    ignore_warn: '0',
    format: 'json',
  });
  assert.deepEqual(forms[3], {
    format: 'json',
    ...Object.fromEntries(
      id.map((fid) => ['files_new_name[' + fid + ']', fid + '.txt']),
    ),
  });
  for (const values of [
    [],
    ['0'],
    ['3', '3'],
    Array.from({ length: batchSize + 1 }, (_, i) => String(i + 1)),
  ])
    await assert.rejects(
      drive({ type: 'drive', action: 'trash', cid: '0', id: values }, request),
    );
  assert.equal(forms.length, 4);
});

test('one denied write stops later batches, with no retry', async () => {
  const calls: DriveCommand[] = [];
  const write = batchWrites(async (cmd) => {
    calls.push(cmd);
    return drive(cmd, async () =>
      Response.json({ state: false, errno: 990009 }),
    );
  });
  const result = await Promise.allSettled(
    Array.from({ length: batchSize + 1 }, (_, i) =>
      write({ action: 'trash', cid: '0', id: String(i + 1) }),
    ),
  );
  assert.equal(calls.length, 1);
  assert.ok(
    result.every(
      (r) => r.status === 'rejected' && r.reason instanceof AccessLimit,
    ),
  );
});

test('flatten verifies partial moves and partial directory removal without deleting failed branches', async () => {
  const data: Record<string, { cid?: string; fid?: string; n: string }[]> = {
    '0': [
      { cid: '1', n: 'A' },
      { cid: '2', n: 'B' },
      { cid: '3', n: 'C' },
    ],
    '1': [
      { fid: '11', n: 'one' },
      { fid: '12', n: 'two' },
      { fid: '13', n: 'three' },
    ],
    '2': [],
    '3': [],
  };
  const writes: unknown[] = [];
  const shell = createConsole(async <T>(cmd: Command) => {
    if (cmd.type === 'explorer:list')
      return parsePage({
        state: true,
        data: data[cmd.cid],
        path: [{ cid: cmd.cid, name: '' }],
      }) as T;
    assert.equal(cmd.type, 'drive');
    if (cmd.action === 'move') {
      writes.push(cmd.id);
      data['0']!.push(...data['1']!.splice(0, 2));
    } else if (cmd.action === 'trash') {
      writes.push(cmd.id);
      data['0'] = data['0']!.filter((e) => e.cid !== '2');
    } else throw Error('Unexpected request');
    return true as T;
  });
  const result = await shell.flatten({ raw: true });
  assert.deepEqual(writes, [
    ['11', '13', '12'],
    ['2', '3'],
  ]);
  assert.equal(result.moved, 2);
  assert.equal(result.failed, 2);
  assert.equal(result.removed, 1);
  assert.equal(data['1']![0]?.fid, '13');
  assert.deepEqual(
    result.actions.filter((a) => a.action === 'error').map((a) => a.id),
    ['13', '3'],
  );
});

test('flatten splits large single-parent inputs and verifies once per batch', async () => {
  const files = Array.from({ length: batchSize * 2 + 1 }, (_, i) => ({
    fid: String(i + 10),
    n: 'file-' + i,
  }));
  const target: typeof files = [];
  const sizes: number[] = [];
  let folder = true,
    reads = 0;
  const shell = createConsole(async <T>(cmd: Command) => {
    if (cmd.type === 'explorer:list') {
      reads++;
      const data =
        cmd.cid === '0'
          ? [...target, ...(folder ? [{ cid: '1', n: 'source' }] : [])]
          : files;
      return parsePage({
        state: true,
        data,
        path: [{ cid: cmd.cid, name: '' }],
      }) as T;
    }
    assert.equal(cmd.type, 'drive');
    if (cmd.action === 'move') {
      const ids = cmd.id;
      assert.ok(Array.isArray(ids));
      sizes.push(ids.length);
      for (const id of ids)
        target.push(
          ...files.splice(
            files.findIndex((f) => f.fid === id),
            1,
          ),
        );
    } else if (cmd.action === 'trash') {
      assert.equal(files.length, 0);
      folder = false;
    } else throw Error('Unexpected request');
    return true as T;
  });
  const result = await shell.flatten({ raw: true });
  assert.equal(result.failed, 0);
  assert.equal(result.moved, batchSize * 2 + 1);
  assert.deepEqual(sizes, [batchSize, batchSize, 1]);
  assert.equal(reads, 2 + 3 * sizes.length + 2);
});

test('rate limit after backup stops flatten before any further read or write', async () => {
  let name = 'x.txt';
  let stopped = false,
    extra = 0;
  const shell = createConsole(async <T>(cmd: Command) => {
    if (stopped) extra++;
    if (cmd.type === 'explorer:list') {
      const data =
        cmd.cid === '0'
          ? [
              { cid: '1', n: 'a' },
              { fid: '2', n: name },
            ]
          : [{ fid: '3', n: 'x.txt' }];
      return parsePage({
        state: true,
        data,
        path: [{ cid: cmd.cid, name: '' }],
      }) as T;
    }
    assert.equal(cmd.type, 'drive');
    if (cmd.action === 'renames') {
      name = cmd.items[0]!.name;
      return true as T;
    }
    assert.equal(cmd.action, 'move');
    stopped = true;
    return (await drive(
      cmd,
      async () =>
        new Response(null, { status: 429, headers: { 'Retry-After': '120' } }),
    )) as T;
  });
  await assert.rejects(
    shell.flatten({ overwrite: true, raw: true }),
    /429.*Gallery-backup-/,
  );
  assert.equal(extra, 0);
});

test('concurrent renames reconcile partial rejection from one fresh listing', async () => {
  let reads = 0,
    writes = 0;
  const shell = createConsole(async <T>(cmd: Command) => {
    if (cmd.type === 'explorer:list') {
      reads++;
      return parsePage({
        state: true,
        data: [
          { fid: '2', n: writes ? 'new-a' : 'a' },
          { fid: '3', n: 'b' },
        ],
      }) as T;
    }
    assert.equal(cmd.type, 'drive');
    assert.equal(cmd.action, 'renames');
    assert.equal(cmd.items.length, 2);
    writes++;
    throw Error('Partial failure');
  });
  const results = await Promise.allSettled(
    ['a', 'b'].map((n) => shell.mv(n, 'new-' + n, { raw: true })),
  );
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'rejected'],
  );
  assert.equal(reads, 2);
  assert.equal(writes, 1);
});
