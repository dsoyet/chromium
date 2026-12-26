import assert from 'node:assert/strict';
import { chromium, type Page, type Worker } from 'playwright';
import { extension, galleryPage, galleryRunner } from '../scripts/runner';
import type { FileType } from '../lib/drive';
import type { createConsole } from '../lib/console';
declare global {
  interface Window extends ReturnType<typeof createConsole> {}
}

// Upload a synthetic file without adding upload permissions to Gallery.
async function seed(page: Page, cid: string, filename = 'gallery-fixture.txt') {
  const blob = new Blob([crypto.randomUUID()]);
  const ticket = await page.evaluate(
    async ({ cid, filename, size }) => {
      const response = await fetch(
        'https://uplb.115.com/3.0/sampleinitupload.php',
        {
          method: 'POST',
          credentials: 'include',
          redirect: 'error',
          body: new URLSearchParams({
            target: 'U_1_' + cid,
            filename,
            filesize: String(size),
          }),
        },
      );
      return response.json();
    },
    { cid, filename, size: blob.size },
  );
  const host = new URL(ticket.host);
  assert.equal(host.origin, 'https://fhnfile.oss-cn-shenzhen.aliyuncs.com');
  const form = new FormData();
  form.set('name', filename);
  for (const [key, source] of Object.entries({
    key: 'object',
    policy: 'policy',
    OSSAccessKeyId: 'accessid',
    callback: 'callback',
    signature: 'signature',
  })) {
    assert.ok(ticket[source]);
    form.set(key, ticket[source]);
  }
  form.set('success_action_status', '200');
  form.set('file', blob, filename);
  const upload = await fetch(host, {
    method: 'POST',
    body: form,
    redirect: 'error',
  });
  assert.ok(upload.ok, 'Fixture upload failed');
  assert.equal(((await upload.json()) as { state: boolean }).state, true);
  return filename;
}

async function countCalls(worker: Worker) {
  const stats = await worker.evaluateHandle(() => {
    const send = globalThis.fetch;
    const calls: Record<string, number> = {};
    globalThis.fetch = (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === 'webapi.115.com')
        calls[url.pathname] = (calls[url.pathname] ?? 0) + 1;
      return send(input, init);
    };
    return () => {
      globalThis.fetch = send;
      return calls;
    };
  });

  return () => stats.evaluate((stop) => stop());
}

function compareCalls(
  name: string,
  before: Record<string, number>,
  after: Record<string, number>,
) {
  const total = (counts: Record<string, number>) =>
    Object.values(counts).reduce((a, b) => a + b, 0);
  console.log(name, total(before), '->', total(after), { before, after });
  assert.ok(total(after) < total(before));
}

async function testBatch(page: Page, worker: Worker) {
  await page.evaluate(async () => {
    await window.mkdir('out');
    await window.mkdir('other');
  });
  const stop = await countCalls(worker);
  const names = ['one.txt', 'two.txt'];
  const deleted = await page.evaluate(async (names) => {
    const opts = { raw: true } as const;
    const copies = await Promise.all(
      names.map((n) => window.cp('flat/' + n, 'out', opts)),
    );
    const renamed = await Promise.all(
      names.map((n) => window.mv('out/' + n, 'out/new-' + n, opts)),
    );
    const moved = await Promise.all(
      names.map((n) => window.mv('out/new-' + n, 'other', opts)),
    );
    const trashed = await Promise.all(
      names.map((n) => window.rm('other/new-' + n, opts)),
    );
    return { copies, renamed, moved, trashed };
  }, names);
  const calls = await stop();
  // Same two files, executed sequentially by the 7e3966d Console.
  compareCalls(
    'copy/rename/move/trash',
    {
      '/files': 37,
      '/files/copy': 2,
      '/files/batch_rename': 2,
      '/files/move': 2,
      '/rb/delete': 2,
    },
    calls,
  );
  for (const endpoint of [
    '/files/copy',
    '/files/batch_rename',
    '/files/move',
    '/rb/delete',
  ])
    assert.equal(calls[endpoint], 1, endpoint);
  const ids = deleted.copies.map((e) => e.id);
  assert.equal(new Set(ids).size, 2);
  for (const group of [deleted.renamed, deleted.moved, deleted.trashed])
    assert.deepEqual(
      group.map((e) => e.id),
      ids,
    );
  assert.equal(
    await page.evaluate(
      async () => (await window.ls('other', { raw: true })).length,
    ),
    0,
  );
  // Simulate one stale source with an ID just recycled by this test.
  const stale = ids[1]!;
  await worker.evaluate((stale) => {
    const send = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      if (
        new URL(String(input)).pathname === '/files/copy' &&
        init?.body instanceof URLSearchParams &&
        init.body.has('fid[1]')
      ) {
        globalThis.fetch = send;
        init.body.set('fid[1]', stale);
      }
      return send(input, init);
    };
  }, stale);
  const partial = await page.evaluate(async (names) => {
    const opts = { raw: true } as const;
    const results = await Promise.allSettled(
      names.map((n) => window.cp('flat/' + n, 'out', opts)),
    );
    return {
      statuses: results.map((r) => r.status),
      files: (await window.ls('out', opts)).map((e) => e.name),
    };
  }, names);
  assert.deepEqual(partial, {
    statuses: ['fulfilled', 'rejected'],
    files: ['one.txt'],
  });
  console.log('PASS: batched copy, rename, move, recycle and partial copy');
}

async function testTyped(page: Page, worker: Worker) {
  const mkdir = (name: string) =>
    page.evaluate((n) => window.mkdir(n, { raw: true }), name);
  const root = await mkdir('typed');
  const a = await mkdir('typed/A');
  const b = await mkdir('typed/B');
  const deep = await mkdir('typed/A/deep');
  await seed(page, root.id, 'keep.txt');
  await seed(page, root.id, 'same.zip');
  await seed(page, deep.id, 'same.zip');
  await seed(page, a.id, 'one.zip');
  await seed(page, b.id, 'two.zip');
  await seed(page, b.id, 'clip.mp4');
  await seed(page, deep.id, 'photo.jpg');
  await seed(page, b.id, 'discard.txt');
  await page.evaluate(() => window.cd('typed'));
  const ls = (name: string) =>
    page.evaluate((n) => window.ls(n, { raw: true }), name);
  const keep = (await ls('.')).find((e) => e.name === 'keep.txt')!;
  const winner = (await ls('A/deep')).find((e) => e.name === 'same.zip')!;
  const run = async (types: FileType[], dryRun: boolean) => {
    const stop = await countCalls(worker);
    try {
      return await page.evaluate(
        ({ types, dryRun }) =>
          window.flatten({
            types,
            discardOthers: true,
            overwrite: true,
            dryRun,
            raw: true,
          }),
        { types, dryRun },
      );
    } finally {
      const calls = await stop();
      console.log(types, dryRun ? 'preview' : 'extract', calls);
      if (dryRun) assert.deepEqual(calls, { '/files': 1 + types.length });
      else {
        assert.equal(calls['/files/move'], 2);
        assert.equal(calls['/rb/delete'], 2);
      }
    }
  };
  for (const type of ['video', 'image'] as const)
    assert.equal((await run([type], true)).moved, 1);
  const all: FileType[] = ['archive', 'video', 'image'];
  const plan = await run(all, true);
  assert.deepEqual([plan.moved, plan.overwritten, plan.removed], [5, 1, 2]);
  assert.deepEqual((await run(all, false)).actions, plan.actions);
  const files = await ls('.');
  assert.deepEqual(files.map((e) => e.name).sort(), [
    'clip.mp4',
    'keep.txt',
    'one.zip',
    'photo.jpg',
    'same.zip',
    'two.zip',
  ]);
  assert.equal(files.find((e) => e.name === 'keep.txt')?.id, keep.id);
  assert.equal(files.find((e) => e.name === 'same.zip')?.id, winner.id);
  await page.evaluate(() => window.cd('..'));
  console.log('PASS: typed flatten');
}

async function testFlatten(page: Page, worker: Worker, base: string) {
  const mkdir = (path: string) =>
    page.evaluate((name) => window.mkdir(name, { raw: true }), path);
  const ls = (path: string) =>
    page.evaluate((name) => window.ls(name, { raw: true }), path);
  const root = await mkdir('flat');
  const a = await mkdir('flat/A');
  const deep = await mkdir('flat/A/deep');
  const filename = await seed(page, root.id);
  await seed(page, deep.id);
  const original = (await ls('flat')).find((e) => e.name === filename)!;
  const first = (await ls('flat/A/deep'))[0]!;
  assert.ok(original.id && first.id && original.id !== first.id);
  await page.evaluate(() => window.cd('flat'));
  const skipped = await page.evaluate(() => window.flatten({ raw: true }));
  assert.equal(skipped.skipped, 1);
  assert.equal(skipped.removed, 0);

  // Reject only this synthetic file's move. Backup and restore use the real API.
  await worker.evaluate((fid) => {
    const send = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      if (
        new URL(String(input)).pathname === '/files/move' &&
        init?.body instanceof URLSearchParams &&
        init.body.get('fid[0]') === fid
      ) {
        globalThis.fetch = send;
        return Response.json({ state: false, errno: 98765 });
      }
      return send(input, init);
    };
  }, first.id);
  const failed = await page.evaluate(() =>
    window.flatten({ overwrite: true, raw: true }),
  );
  assert.equal(failed.failed, 1);
  assert.match(failed.actions[0]?.reason ?? '', /98765/);
  assert.equal(failed.removed, 0);
  assert.equal((await ls('A/deep'))[0]?.id, first.id);
  assert.equal(
    (await ls('.')).find((e) => e.name === filename)?.id,
    original.id,
  );

  const b = await mkdir('B');
  await seed(page, b.id);
  const last = (await ls('B'))[0]!;
  await seed(page, a.id, 'sibling.txt');
  await seed(page, a.id, 'one.txt');
  await seed(page, deep.id, 'two.txt');
  await seed(page, b.id, 'three.txt');
  const unique = (await ls('A')).find((e) => e.name === 'sibling.txt')!;
  await page.evaluate(() => window.cd('..'));
  const target = '/' + base + '/flat';
  const run = (dryRun: boolean) =>
    page.evaluate(
      ({ target, dryRun }) =>
        window.flatten(target, { overwrite: true, dryRun, raw: true }),
      { target, dryRun },
    );
  const preview = await run(true);
  assert.equal(preview.moved, 6);
  assert.equal(preview.overwritten, 2);
  assert.equal(preview.removed, 3);
  assert.deepEqual(
    preview.actions
      .filter((a) => a.action === 'overwrite')
      .map((a) => [a.id, a.replacedId]),
    [
      [first.id, original.id],
      [last.id, first.id],
    ],
  );
  assert.equal((await ls('flat/A/deep'))[0]?.id, first.id);
  assert.equal(
    (await ls('flat')).find((e) => e.name === filename)?.id,
    original.id,
  );
  const stop = await countCalls(worker);
  const result = await run(false);
  const calls = await stop();
  // Measured on 7e3966d with this exact fixture (setup and preview excluded).
  compareCalls(
    'flatten',
    {
      '/files': 29,
      '/files/move': 6,
      '/files/batch_rename': 2,
      '/rb/delete': 5,
    },
    calls,
  );
  if (result.failed)
    console.log(
      'Flatten errors',
      result.actions.filter((a) => a.action === 'error'),
    );
  assert.equal(result.failed, 0, JSON.stringify(result.actions));
  assert.equal(calls['/files/move'], 3);
  assert.equal(calls['/rb/delete'], 4);
  assert.deepEqual(result.actions, preview.actions);
  const files = await ls('flat');
  assert.equal(files.length, 5);
  assert.equal(files.find((e) => e.name === filename)?.id, last.id);
  assert.equal(files.find((e) => e.name === 'sibling.txt')?.id, unique.id);
  assert.equal(await page.evaluate(() => window.pwd()), '/' + base);
  console.log(
    'PASS: live flatten preview, conflict, failed move rollback, nested overwrite and empty directory cleanup',
  );
}

const runner = galleryRunner(extension);
try {
  await runner.openBrowser();
  const browser = await chromium.connectOverCDP(
    'http://127.0.0.1:' + (process.env.GALLERY_CDP_PORT || 9335),
  );
  const context = browser.contexts()[0]!;
  // Chromium can reuse an older MV3 worker for an unpacked extension.
  const workerUrl = new URL('/background.js', galleryPage).href;
  const startup = await context.newPage();
  await startup.goto(galleryPage);
  const old = context.serviceWorkers().find((w) => w.url() === workerUrl);
  assert.ok(old);
  const closed = old.waitForEvent('close', { timeout: 10000 });
  const ready = context.waitForEvent('serviceworker', {
    predicate: (w) => w.url() === workerUrl,
    timeout: 12000,
  });
  await old.evaluate('setTimeout(()=>chrome.runtime.reload(),50)');
  await closed;
  const worker = await ready;
  const page = await context.newPage();
  await page.goto(galleryPage);
  const check = (await page.evaluate(
    "chrome.runtime.sendMessage({type:'drive',action:'renames',items:[]})",
  )) as { network: number; error: string };
  assert.equal(check.network, 0);
  assert.equal(check.error, 'Invalid 115 batch');
  assert.deepEqual(await page.evaluate(() => window.pwd({ raw: true })), {
    path: '/',
    id: '0',
  });
  const dir = 'gallery-e2e-' + crypto.randomUUID();
  console.log('Creating test directory', dir);
  const created = await page.evaluate(
    (name) => window.mkdir(name, { raw: true }),
    dir,
  );
  assert.match(created.id, /^[1-9]\d*$/);
  try {
    assert.equal(
      (await page.evaluate((name) => window.cd('/' + name, { raw: true }), dir))
        .id,
      created.id,
    );
    assert.equal(
      await page.evaluate(async () => (await window.ls({ raw: true })).length),
      0,
    );
    if (!process.argv.includes('--flatten-only')) {
      const filename = await seed(page, created.id);
      await page.evaluate(() => window.mkdir('sub'));
      const original = await page.evaluate(
        async (name) =>
          (await window.ls({ raw: true })).find((e) => e.name === name),
        filename,
      );
      assert.ok(original);
      const sibling = await page.evaluate(
        (name) => window.cp(name, 'sibling.txt', { raw: true }),
        filename,
      );
      assert.notEqual(sibling.id, original.id);
      assert.ok(
        await page.evaluate(
          async (id) =>
            (await window.ls({ raw: true })).some(
              (e) => e.id === id && e.name === 'sibling.txt',
            ),
          sibling.id,
        ),
      );
      const copied = await page.evaluate(
        (name) => window.cp(name, 'sub', { raw: true }),
        filename,
      );
      assert.notEqual(copied.id, original.id);
      const renamed = await page.evaluate(
        (name) => window.mv('sub/' + name, 'sub/new.txt', { raw: true }),
        filename,
      );
      assert.equal(renamed.id, copied.id);
      const moved = await page.evaluate(() =>
        window.mv('sub/new.txt', '.', { raw: true }),
      );
      assert.equal(moved.id, copied.id);
      // Search indexing can lag behind directory listings.
      for (let attempt = 0; ; attempt++) {
        if (
          await page.evaluate(
            async (id) =>
              (await window.find('new.txt', { raw: true })).some(
                (e) => e.id === id,
              ),
            copied.id,
          )
        )
          break;
        assert.ok(attempt < 6, 'Search did not return the moved file');
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      const [output] = await Promise.all([
        page.waitForEvent('console', {
          predicate: (msg) => msg.type() === 'table',
          timeout: 12000,
        }),
        page.evaluate(() => window.find('new.txt')),
      ]);
      const rows = (await output.args()[0]!.jsonValue()) as {
        Name: string;
        Path: string;
      }[];
      assert.ok(
        rows.some((row) => row.Name === 'new.txt' && row.Path === '/' + dir),
      );
      assert.equal(
        (await page.evaluate(() => window.rm('./new.txt', { raw: true }))).id,
        copied.id,
      );
      assert.equal(
        await page.evaluate(async () =>
          (await window.ls('sub/..', { raw: true })).some(
            (e) => e.name === 'new.txt',
          ),
        ),
        false,
      );
    }

    await testTyped(page, worker);
    await testFlatten(page, worker, dir);
    await testBatch(page, worker);
  } catch (error) {
    console.error('Live check failed', error);
    throw error;
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await page.evaluate(() => window.cd('/'));
    assert.equal(
      await page.evaluate(
        async (name) =>
          (await window.ls({ raw: true })).find((e) => e.name === name)?.id,
        dir,
      ),
      created.id,
    );
    assert.equal(
      (await page.evaluate((name) => window.rm(name, { raw: true }), dir)).id,
      created.id,
    );
    assert.ok(
      await page.evaluate(
        async (id) =>
          (await window.ls({ raw: true })).every((e) => e.id !== id),
        created.id,
      ),
    );
    console.log('Test directory sent to recycle bin');
  }
  console.log('PASS: live 115 Console');
} finally {
  await runner.closeBrowser?.();
}
