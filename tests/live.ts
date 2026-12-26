import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { extension, galleryPage, galleryRunner } from '../scripts/runner';
import type { createConsole } from '../lib/console';
declare global {
  interface Window extends ReturnType<typeof createConsole> {}
}

// Upload a synthetic file without adding upload permissions to Gallery.
async function seed(page: Page, cid: string) {
  const filename = 'gallery-fixture.txt';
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

const runner = galleryRunner(extension);
try {
  await runner.openBrowser();
  const browser = await chromium.connectOverCDP(
    'http://127.0.0.1:' + (process.env.GALLERY_CDP_PORT || 9335),
  );
  const context = browser.contexts()[0]!;
  const page = await context.newPage();
  await page.goto(galleryPage);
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
  } finally {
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
