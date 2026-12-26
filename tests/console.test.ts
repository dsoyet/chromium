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
    assert.equal(cmd.limit, 1150);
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
  assert.deepEqual(await shell.cd('/../work/.', { raw: true }), {
    id: '7',
    path: '/work',
  });
  assert.deepEqual(
    (await shell.ls({ raw: true })).map((e) => e.id),
    ['11', '12', '13'],
  );
  await assert.rejects(shell.rm('a'), /Ambiguous/);
  await assert.rejects(shell.cd('../work/a'), /Ambiguous/);
  await assert.rejects(shell.mv('b', './b'), /exists/);
  await assert.rejects(shell.rm('/work'), /working directory/);
  await assert.rejects(shell.rm('/'), /Expected/);
  assert.equal(await shell.pwd(), '/work');
  assert.equal(await shell.cd('..'), '/');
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
    cid: '0',
    id: '9007199254740993',
  } as const;
  await assert.rejects(drive(cmd, request), /outcome unknown/);
  await assert.rejects(drive({ ...cmd, id: '0' }, request), /Invalid/);
  assert.deepEqual(calls, [
    'POST https://webapi.115.com/rb/delete fid%5B0%5D=9007199254740993&pid=0&ignore_warn=0&format=json include',
  ]);
});

test('interactive commands display once, raw commands keep byte counts and skip rendering', async () => {
  const data = [
    { fid: '12', cid: '7', n: 'notes.txt', s: '1536', te: '1700000000' },
    { cid: '8', pid: '7', n: 'notes' },
    { fid: '13', cid: '0', n: 'notes.bak', s: '0' },
  ];
  let lookups = 0;
  const shell = createConsole(async <T>(cmd: Command) => {
    if (cmd.type === 'drive' && cmd.action === 'mkdir') return '42' as T;
    if (cmd.type === 'explorer:list' && cmd.cid === '7') {
      lookups++;
      return parsePage({
        state: true,
        data: [],
        path: [
          { cid: '0', name: 'Root' },
          { cid: '5', name: 'Docs' },
          { cid: '7', name: 'Work' },
        ],
      }) as T;
    }
    return parsePage({ state: true, data }) as T;
  });
  const tables: Record<string, string>[][] = [];
  const messages: string[] = [];
  const { table, log } = console;
  try {
    console.table = (rows) => tables.push(rows);
    console.log = (message) => messages.push(message);
    assert.equal(await shell.ls(), undefined);
    assert.equal(await shell.find('notes'), undefined);
    await shell.mkdir('new');
    await assert.rejects(shell.mkdir('notes'), /exists/);
    assert.equal((await shell.ls('.', { raw: true }))[0]?.size, 1536);
    assert.equal((await shell.find('notes', { raw: true }))[1]?.parentId, '7');
    assert.equal((await shell.mkdir('silent', { raw: true })).id, '42');
  } finally {
    console.table = table;
    console.log = log;
  }
  assert.deepEqual(messages, ['Created new']);
  assert.equal(tables.length, 2);
  assert.deepEqual(tables[0]?.[0], {
    Name: 'notes.txt',
    Type: 'file',
    Size: '1.5 KiB',
    Modified: new Date(1700000000000).toLocaleString(),
  });
  assert.equal(tables[0]?.[1]?.Size, '-');
  assert.equal(tables[0]?.[2]?.Size, '0 B');
  assert.deepEqual(
    tables[1]?.map((row) => row.Path),
    ['/Docs/Work', '/Docs/Work', '/'],
  );
  assert.equal(lookups, 1);
});
test('search uses the scoped Web query and native pagination', async () => {
  await drive(
    { type: 'drive', action: 'search', cid: '7', keyword: 'a b', offset: 50 },
    async (input) => {
      const url = new URL(String(input));
      assert.equal(url.pathname, '/files/search');
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        aid: '1',
        cid: '7',
        search_value: 'a b',
        offset: '50',
        limit: '50',
        type: '0',
        count_folders: '1',
        resp_ver: '0',
        format: 'json',
      });
      return Response.json({ state: true, data: [], count: 50 });
    },
  );
});
