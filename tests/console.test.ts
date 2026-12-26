import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConsole } from '../lib/console.ts';
import { drive } from '../lib/drive.ts';
import type { Command } from '../lib/backend.ts';
import { parsePage } from '../lib/model.ts';

test('paths use all pages and reject ambiguous or unsafe operations before writing', async () => {
  const shell = createConsole(async <T>(cmd: Command) => {
    assert.equal(cmd.type, 'explorer:list');
    const { cid, offset } = cmd;
    const data =
      cid === '0'
        ? [{ cid: '7', n: 'work' }]
        : offset === 0
          ? [
              { fid: '11', n: 'a' },
              { fid: '12', n: 'b' },
            ]
          : [{ cid: '13', n: 'a' }];
    return parsePage({
      state: true,
      path: [{ cid, name: 'work' }],
      data,
      count: cid === '0' ? 1 : 3,
    }) as T;
  });
  assert.deepEqual(await shell.cd('/../work/.'), { id: '7', path: '/work' });
  assert.deepEqual(
    (await shell.ls()).map((e) => e.id),
    ['11', '12', '13'],
  );
  await assert.rejects(shell.rm('a'), /Ambiguous/);
  await assert.rejects(shell.cd('../work/a'), /Ambiguous/);
  await assert.rejects(shell.mv('b', './b'), /exists/);
  await assert.rejects(shell.rm('/work'), /working directory/);
  await assert.rejects(shell.rm('/'), /Expected/);
  assert.equal((await shell.pwd()).id, '7');
  assert.equal((await shell.cd('..')).id, '0');
});

test('trash uses only the recycle endpoint, never retries an uncertain write or accepts root', async () => {
  const calls: string[] = [];
  const request: typeof fetch = async (url, options) => {
    calls.push(
      [options?.method, url, options?.body, options?.credentials].join(' '),
    );
    throw Error('Disconnected');
  };
  const cmd = {
    type: 'drive',
    action: 'trash',
    id: '9007199254740993',
  } as const;
  await assert.rejects(drive(cmd, request), /outcome unknown/);
  await assert.rejects(drive({ ...cmd, id: '0' }, request), /Invalid/);
  assert.deepEqual(calls, [
    'POST https://webapi.115.com/rb/delete fid=9007199254740993 include',
  ]);
});
