import { AccessLimit, checkAccess, type DriveCommand } from './drive';
import { API, directoryUrl, id, PAGE_SIZE, parsePage } from './model.ts';

export type Command =
  | DriveCommand
  | { type: 'explorer:video'; pickcode: string }
  | { type: 'explorer:subtitle'; pickcode: string }
  | { type: 'explorer:list'; cid: string; offset: number; limit: number }
  | { type: 'explorer:covers'; cid: string; offset: number }
  | { type: 'explorer:image'; fid: string; url: string; load: boolean };

export const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function list(
  cid: string,
  offset: number,
  limit: number,
  request = fetch,
) {
  const response = await request(directoryUrl(cid, offset, limit), {
    credentials: 'include',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  checkAccess(response);
  if (!response.ok) throw new Error('115 目录服务未响应。');
  const data = await response.json();
  checkAccess(response, data);
  return parsePage(data);
}

// All Console requests and Explorer listings share one paced queue.
let tail = Promise.resolve();
let nextRequest = 0;
let blockedUntil = 0;
let pending = 0;
const nextWrite = new Map<string, number>();

export function queued<T>(run: () => Promise<T>, action = 'list') {
  if (pending >= 32)
    return Promise.reject(new AccessLimit('115 directory queue full.'));
  pending++;
  const result = tail
    .then(async () => {
      if (Date.now() < blockedUntil)
        throw new AccessLimit('115 access restricted. Wait before retrying.');
      const wait =
        Math.max(nextRequest, nextWrite.get(action) ?? 0) - Date.now();
      if (wait > 0) await pause(wait);
      nextRequest = Date.now() + 300;
      if (['trash', 'move', 'copy'].includes(action))
        nextWrite.set(action, Date.now() + 1500);
      try {
        return await run();
      } catch (error) {
        if (error instanceof AccessLimit)
          blockedUntil = Date.now() + error.cooldown;
        throw error;
      }
    })
    .finally(() => {
      pending--;
    });
  tail = result.then(
    () => {},
    () => {},
  );
  return result;
}

export async function generate(
  cid: string,
  offset: number,
  request = fetch,
  wait = pause,
) {
  const page = await list(cid, offset, PAGE_SIZE, request);
  const ids = [
    ...new Set(
      page.data
        .filter((file) => file.iv === 1 && file.ec === 0)
        .map((file) => id(file.fid))
        .filter((file) => file && file !== '0'),
    ),
  ].slice(0, 5);
  let generated = 0;
  let failed = false;
  for (const fid of ids) {
    if (generated) await wait(1000);
    try {
      const response = await request(new URL('/files/cover', API), {
        method: 'POST',
        credentials: 'include',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        body: new URLSearchParams({ file_id: fid!, show: '1' }),
      });
      const reply = await response.json();
      if (!response.ok || !(reply?.state === true || reply?.state === 1))
        throw new Error();
      generated++;
    } catch {
      failed = true;
      break;
    }
  }
  if (generated) await wait(2500);
  return { generated, failed };
}
