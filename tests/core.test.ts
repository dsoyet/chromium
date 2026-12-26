import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AccessLimit } from '../lib/drive.ts';
import { createFileApi } from '../lib/backend.ts';
import {
  directoryUrl,
  fileRoute,
  getCoverUrl,
  nativeFolder,
  normalizeColumns,
  parsePage,
  playbackUrl,
  visibleFiles,
} from '../lib/model.ts';

test('restricts app routes and official player destinations', () => {
  assert.equal(fileRoute('https://115.com/storage/allfiles?cid=12'), true);
  for (const url of [
    'http://115.com/storage/allfiles',
    'https://115.com.evil.test/storage/allfiles',
    'https://115.com/players/video/demo',
    'about:blank',
  ])
    assert.equal(fileRoute(url), false);
  assert.match(nativeFolder('123'), /cid=123$/);
  assert.equal(
    playbackUrl('sample12'),
    'https://115.com/players/video/sample12',
  );
  assert.equal(playbackUrl('../bad'), undefined);
  assert.throws(() => directoryUrl('1&bad=2', 0, 100), /目录参数/);
  assert.throws(() => directoryUrl('0', -1, 100), /目录参数/);
  assert.throws(() => directoryUrl('0', 0, 1151), /目录参数/);
});

test('normalizes legacy numeric strings, identifies folders and preserves video filtering', () => {
  const page = parsePage({
    state: true,
    count: 20,
    data: [
      { n: 'Folder', cid: '7' },
      { n: 'Clip', fid: '100000000000000001', cid: '7', iv: '1' },
      { n: 'Notes', fid: '23', cid: '7', iv: 0 },
      null,
    ],
    path: [{ cid: 0, name: 'Root' }],
  });
  assert.equal(page.count, 20);
  assert.deepEqual(page.path, [{ cid: '0', name: 'Root' }]);
  assert.deepEqual(
    visibleFiles(page.data).map((f) => f.n),
    ['Folder', 'Clip'],
  );
  assert.deepEqual([null, 1, 5.6, 200].map(normalizeColumns), [5, 2, 6, 10]);
  assert.throws(() => parsePage({ state: false, data: [] }), /目录读取失败/);
});

test('allows only owned HTTPS cover URLs and preserves signatures', () => {
  const base = 'https://cdnimg.115.com/cover/demo.jpg';
  const file = { n: 'clip', iv: 1, ec: 1 };
  assert.equal(
    getCoverUrl({ ...file, u: base + '?x-oss-process=style%2F128&t=123' }),
    base,
  );
  assert.equal(
    getCoverUrl({
      ...file,
      u: base + '?x-oss-process=style/128&signature=abc',
    }),
    base + '?x-oss-process=style/128&signature=abc',
  );
  assert.equal(getCoverUrl({ ...file, u: 'https://115.com.evil.test/a' }), '');
  assert.equal(
    getCoverUrl({ ...file, sha: 'a'.repeat(40) }),
    'https://cdnimg.115.com/thumb/' + 'a'.repeat(40) + '.jpg',
  );
});

test('uses the Web directory API and submits at most five covers with pacing', async () => {
  const ids: string[] = [];
  let time = 0;
  const { list, generate } = createFileApi(
    undefined,
    () => time,
    async (ms) => {
      time += ms;
    },
  );
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://webapi.115.com');
    assert.equal(init?.credentials, 'include');
    assert.equal(init.redirect, 'error');
    if (url.pathname === '/files') {
      assert.equal(url.searchParams.get('cid'), '7');
      return Response.json({
        state: true,
        data: Array.from({ length: 7 }, (_, index) => ({
          fid: String(index + 1),
          n: 'clip',
          iv: 1,
          ec: 0,
        })),
      });
    }
    assert.equal(url.pathname, '/files/cover');
    const body = new URLSearchParams(String(init.body));
    assert.equal(body.get('show'), '1');
    ids.push(body.get('file_id')!);
    return Response.json({ state: true });
  };
  assert.equal((await list('7', 0, 100, request)).data.length, 7);
  assert.deepEqual(await generate('7', 0, request), {
    generated: 5,
    failed: false,
  });
  assert.deepEqual(ids, ['1', '2', '3', '4', '5']);
  assert.equal(time, 8500);
});

test('serializes slow reads and batches without catch-up or write retries', async () => {
  let time = 0;
  const api = createFileApi(
    2,
    () => time,
    async (ms) => {
      time += ms;
    },
  );
  const starts: number[] = [];
  const request: typeof fetch = async (_, init) => {
    starts.push(time);
    if (starts.length === 1) {
      await Promise.resolve();
      assert.equal(starts.length, 1);
      time += 1300;
    }
    if (init?.method === 'POST') return new Response(null, { status: 429 });
    return Response.json({ state: true, data: [] });
  };
  const read = () => api.list('0', 0, 100, request);
  const results = await Promise.allSettled([
    read(),
    api.drive(
      { type: 'drive', action: 'search', cid: '0', keyword: 'a', offset: 100 },
      request,
    ),
    api.drive(
      { type: 'drive', action: 'trash', cid: '0', id: ['1', '2'] },
      request,
    ),
    read(),
  ]);
  assert.deepEqual(
    results.map(
      (r) => r.status === 'rejected' && r.reason instanceof AccessLimit,
    ),
    [false, false, true, true],
  );
  assert.deepEqual(starts, [0, 1300, 1800]);
});
