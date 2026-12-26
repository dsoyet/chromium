import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright';
import { galleryRunner } from './runner';

// Keys can themselves contain names, IDs or signed URLs. Persist only known vocabulary.
const fields = new Set(
  `aid cid pid fid uid file_id parent_id file_name file_size cname n s te pc sha ec iv u pickcode pick_code show folder_as_file offset limit type show_dir fc_mix natsort count_folders format custom_order o asc nf fc strict_cid record_open_time search_value resp_ver ignore_warn conflict_policy action state error errno errNo errcode code message data count path name file_count folder_count page_size order local supports_origin_file video_url download_url file_url url status result list size total`.split(
    ' ',
  ),
);
const segments = new Set(
  'files search add move copy batch_rename rb delete cover video download history category get shortcut index_info movies subtitle'.split(
    ' ',
  ),
);
function key(k: string) {
  if (/^fid\[\d+\]$/.test(k)) return 'fid[]';
  if (/^files_new_name\[\d+\]$/.test(k)) return 'files_new_name[]';
  return fields.has(k) ? k : '*';
}
export function shape(value: unknown, depth = 0): unknown {
  if (value === null) return 'null';
  if (typeof value !== 'object') return typeof value;
  if (depth >= 5) return '...';
  if (Array.isArray(value))
    return value.length ? [shape(value[0], depth + 1)] : [];
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 128)
      .map(([k, v]) => [key(k), shape(v, depth + 1)]),
  );
}
function params(data: URLSearchParams) {
  return Object.fromEntries(Array.from(data.keys(), (k) => [key(k), 'string']));
}
export function describe(method: string, address: string, post?: string) {
  const u = new URL(address);
  if (
    u.protocol !== 'https:' ||
    !(u.hostname === '115.com' || u.hostname.endsWith('.115.com')) ||
    !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)
  )
    return;
  const path = u.pathname
    .split('/')
    .map((x) => (!x || segments.has(x) ? x : '*'))
    .join('/');
  let body: unknown;
  if (post) {
    try {
      body = shape(JSON.parse(post));
    } catch {
      body = post.startsWith('--')
        ? 'multipart'
        : params(new URLSearchParams(post));
    }
  }
  return {
    method,
    host: ['115.com', 'webapi.115.com'].includes(u.hostname)
      ? u.hostname
      : '*.115.com',
    path,
    query: params(u.searchParams),
    body,
  };
}

async function observe(page: Page, save: (record: object) => void) {
  const session = await page.context().newCDPSession(page);
  const pending = new Map<string, { request: object; status?: number }>();
  session.on(
    'Network.requestWillBeSent',
    ({ requestId, request, type, documentURL }) => {
      pending.delete(requestId);
      if (
        !['Fetch', 'XHR'].includes(type ?? '') ||
        !documentURL.startsWith('https://115.com/')
      )
        return;
      const info = describe(request.method, request.url, request.postData);
      if (info) pending.set(requestId, { request: info });
    },
  );
  session.on('Network.responseReceived', ({ requestId, response }) => {
    const row = pending.get(requestId);
    if (row) row.status = response.status;
  });
  session.on('Network.loadingFailed', ({ requestId }) => {
    const row = pending.get(requestId);
    pending.delete(requestId);
    if (row) save({ ...row.request, status: 'network-error' });
  });
  session.on(
    'Network.loadingFinished',
    async ({ requestId, encodedDataLength }) => {
      const row = pending.get(requestId);
      pending.delete(requestId);
      if (!row) return;
      let response: unknown = 'unavailable',
        state: boolean | undefined;
      // 115 also serves JSON under non-JSON MIME types.
      if (encodedDataLength <= 2_000_000) {
        try {
          const { body, base64Encoded } = await session.send(
            'Network.getResponseBody',
            { requestId },
          );
          const data = JSON.parse(
            base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body,
          );
          response = shape(data);
          if (typeof data?.state === 'boolean') state = data.state;
        } catch {
          /* Non-JSON or evicted response. */
        }
      }
      save({ ...row.request, status: row.status, state, response });
    },
  );
  await session.send('Network.enable', {
    maxResourceBufferSize: 4000000,
    maxTotalBufferSize: 12000000,
    maxPostDataSize: 65536,
  });
}
async function capture() {
  const runner = galleryRunner();
  try {
    await runner.openBrowser();
    const browser = await chromium.connectOverCDP(
      'http://127.0.0.1:' + (process.env.GALLERY_CDP_PORT || 9335),
    );
    const context = browser.contexts()[0]!;
    const page =
      context
        .pages()
        .find((p) => p.url().startsWith('https://115.com/storage/')) ??
      (await context.newPage());
    const file = join(
      mkdtempSync(join(tmpdir(), 'gallery-api-')),
      'schemas.jsonl',
    );
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let failed = false;
    const save = (row: object) => {
      try {
        appendFileSync(file, JSON.stringify(row) + '\n', { mode: 0o600 });
      } catch {
        failed = true;
        finish();
      }
    };
    page.once('close', finish);
    process.once('SIGINT', finish);
    await observe(page, save);
    context.on('page', (popup) => {
      void observe(popup, save).catch(() => {});
    });
    await page.goto('https://115.com/storage/allfiles?cid=0#gallery-official', {
      waitUntil: 'domcontentloaded',
    });
    console.log('Schema output:', file);
    console.log(
      'Use the official page. Close its window or press Enter to finish.',
    );
    process.stdin.once('data', finish);
    await done;
    process.stdin.pause();
    if (failed) throw Error();
  } finally {
    await runner.closeBrowser?.();
  }
}
if (import.meta.main)
  capture().catch(() => {
    console.error(
      'Capture failed. Check 115 Browser, CDP and temporary storage.',
    );
    process.exitCode = 1;
  });
