import { API, directoryUrl, id, PAGE_SIZE, parsePage } from './model.ts';

export type Command =
  | { type: 'explorer:video'; pickcode: string }
  | { type: 'explorer:subtitle'; pickcode: string }
  | { type: 'explorer:list'; cid: string; offset: number; limit: number }
  | { type: 'explorer:covers'; cid: string; offset: number }
  | { type: 'explorer:image'; fid: string; url: string; load: boolean };

const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

class AccessLimit extends Error {}

function checkAccess(response: Response, data?: Record<string, unknown>) {
  const { status } = response;
  const code = Number(
    data?.errno || data?.errNo || data?.errcode || data?.code,
  );
  if (
    [401, 403, 405, 429, 503].includes(status) ||
    [401, 403, 405, 429, 911, 990001, 990005, 990009, 990019].includes(code) ||
    /访问受限|操作频繁|访问频繁|请求过于频繁|稍后再试|安全验证/.test(
      String(data?.error || data?.message || ''),
    )
  )
    throw new AccessLimit('115 访问受限或服务繁忙，请稍后再试。');
}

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
    try {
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
      if (!response.ok || reply?.state !== true) throw new Error();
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
