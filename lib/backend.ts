import { AccessLimit, checkAccess, drive, type DriveCommand } from './drive';
import { API, directoryUrl, id, PAGE_SIZE, parsePage } from './model.ts';

export type Command =
  | DriveCommand
  | { type: 'explorer:video'; pickcode: string }
  | { type: 'explorer:subtitle'; pickcode: string }
  | { type: 'explorer:list'; cid: string; offset: number; limit: number }
  | { type: 'explorer:covers'; cid: string; offset: number }
  | { type: 'explorer:image'; fid: string; url: string; load: boolean };

const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function list(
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

export function createFileApi(
  rate = 1,
  now = () => performance.now(),
  wait = pause,
) {
  const interval = 1000 / (Number.isSafeInteger(rate) && rate > 0 ? rate : 1);
  let tail = Promise.resolve();
  let nextRequest = 0;
  let blockedUntil = 0;
  let pending = 0;

  function queued<T>(run: () => Promise<T>) {
    if (pending >= 32)
      return Promise.reject(new AccessLimit('115 request queue full.'));
    pending++;
    const result = tail
      .then(async () => {
        if (now() < blockedUntil)
          throw new AccessLimit('115 access restricted. Wait before retrying.');
        while (now() < nextRequest) await wait(Math.ceil(nextRequest - now()));
        nextRequest = now() + interval;
        try {
          return await run();
        } catch (error) {
          if (error instanceof AccessLimit)
            blockedUntil = now() + error.cooldown;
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

  async function generate(cid: string, offset: number, request = fetch) {
    const page = await queued(() => list(cid, offset, PAGE_SIZE, request));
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
      try {
        await queued(async () => {
          const response = await request(new URL('/files/cover', API), {
            method: 'POST',
            credentials: 'include',
            redirect: 'error',
            signal: AbortSignal.timeout(8000),
            body: new URLSearchParams({ file_id: fid!, show: '1' }),
          });
          checkAccess(response);
          const reply = await response.json();
          checkAccess(response, reply);
          if (!response.ok || !(reply?.state === true || reply?.state === 1))
            throw new Error();
        });
        generated++;
      } catch (error) {
        if (error instanceof AccessLimit) throw error;
        failed = true;
        break;
      }
    }
    if (generated) await wait(2500);
    return { generated, failed };
  }

  return {
    list: (cid: string, offset: number, limit: number, request = fetch) =>
      queued(() => list(cid, offset, limit, request)),
    drive: (cmd: DriveCommand, request = fetch) =>
      queued(() => drive(cmd, request)),
    generate,
  };
}
