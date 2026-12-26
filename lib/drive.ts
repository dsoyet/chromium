import { API, directoryUrl, id, parsePage } from './model.ts';

export const fileTypes = { video: '4', image: '2', archive: '5' } as const;
export type FileType = keyof typeof fileTypes;

export type DriveCommand = { type: 'drive' } & (
  | { action: 'byType'; cid: string; kind: FileType; offset: number }
  | { action: 'search'; cid: string; keyword: string; offset: number }
  | { action: 'mkdir'; cid: string; name: string }
  | { action: 'move' | 'copy'; id: string | string[]; cid: string }
  | { action: 'renames'; items: { id: string; name: string }[] }
  | { action: 'trash'; cid: string; id: string | string[] }
);

// Client policy, not a server limit.
export const batchSize = 50;
export class AccessLimit extends Error {
  constructor(
    message?: string,
    readonly cooldown = 60_000,
  ) {
    super(message);
  }
}

export function checkAccess(
  response: Response,
  data?: Record<string, unknown>,
) {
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
  ) {
    const retry = response.headers.get('Retry-After');
    const wait =
      retry && !/^\d+$/.test(retry)
        ? Date.parse(retry) - Date.now()
        : Number(retry) * 1000;
    throw new AccessLimit(
      '115 access restricted or busy (' +
        (code || status) +
        '). Stopped. Check results before retrying.',
      Math.max(60_000, wait || 0),
    );
  }
}

function checkedIds(values: string | string[]) {
  const ids = Array.isArray(values) ? values : [values];
  if (!ids.length || ids.length > batchSize || new Set(ids).size !== ids.length)
    throw Error('Invalid 115 batch');
  return ids.map((value) => checkedId(value));
}
function fields(ids: string[]): Record<string, string> {
  return Object.fromEntries(ids.map((id, i) => ['fid[' + i + ']', id]));
}

function checkedId(value: string, root = false) {
  if (typeof value !== 'string' || !id(value) || (!root && /^0+$/.test(value)))
    throw Error('Invalid 115 ID');
  return value;
}

export function checkedName(value: string) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 255 ||
    /[<>"/\\\x00-\x1f]/.test(value) ||
    value === '.' ||
    value === '..'
  )
    throw Error('Invalid name');
  return value;
}

export async function drive(cmd: DriveCommand, request = fetch) {
  async function send(url: URL, form?: Record<string, string>) {
    const response = await request(url, {
      credentials: 'include',
      redirect: 'error',
      cache: 'no-store',
      method: form ? 'POST' : 'GET',
      body: form && new URLSearchParams(form),
      signal: AbortSignal.timeout(9000),
    }).catch(() => null);
    const data = await response?.json().catch(() => null);
    if (response) checkAccess(response, data);
    if (!response?.ok || !data)
      throw Error(
        form
          ? 'Write outcome unknown. Check 115 before retrying.'
          : '115 search failed',
      );
    if (data.state !== true)
      throw Error(
        '115 rejected ' +
          cmd.action +
          ' (' +
          (data.errno ?? data.errNo ?? data.errcode ?? data.code ?? 'unknown') +
          ')',
      );
    return data;
  }
  const write = (path: string, form: Record<string, string>) =>
    send(new URL(path, API), form);
  switch (cmd.action) {
    case 'byType': {
      if (!Object.hasOwn(fileTypes, cmd.kind)) throw Error('Invalid file type');
      const url = directoryUrl(checkedId(cmd.cid, true), cmd.offset, 1150);
      url.searchParams.set('type', fileTypes[cmd.kind]);
      const data = await send(url);
      const page = parsePage(data);
      if (
        data.type !== Number(fileTypes[cmd.kind]) ||
        data.offset !== cmd.offset ||
        !Number.isSafeInteger(data.count) ||
        data.count < cmd.offset + page.data.length ||
        data.data.length !== page.data.length
      )
        throw Error('Invalid file type response');
      return page;
    }
    case 'search': {
      if (
        typeof cmd.keyword !== 'string' ||
        !cmd.keyword.trim() ||
        cmd.keyword.length > 255 ||
        !Number.isInteger(cmd.offset) ||
        cmd.offset < 0 ||
        cmd.offset >= 10000
      )
        throw Error('Invalid query or 115 search limit exceeded');
      const url = new URL('/files/search', API);
      url.search = new URLSearchParams({
        aid: '1',
        cid: checkedId(cmd.cid, true),
        search_value: cmd.keyword,
        offset: String(cmd.offset),
        limit: '50',
        type: '0',
        count_folders: '1',
        resp_ver: '0',
        format: 'json',
      }).toString();
      return parsePage(await send(url));
    }
    case 'mkdir': {
      const result = await write('/files/add', {
        pid: checkedId(cmd.cid, true),
        cname: checkedName(cmd.name),
      });
      return id(result.cid);
    }
    case 'move':
    case 'copy': {
      const ids = checkedIds(cmd.id);
      const args: Record<string, string> = {
        ...fields(ids),
        pid: checkedId(cmd.cid, true),
        format: 'json',
      };
      if (cmd.action === 'move')
        args.conflict_policy = JSON.stringify(
          Object.fromEntries(ids.map((id) => [id, { action: 'keep_both' }])),
        );
      await write('/files/' + cmd.action, args);
      return true;
    }
    case 'renames': {
      const { items } = cmd;
      checkedIds(items.map((item) => item.id));
      await write('/files/batch_rename', {
        format: 'json',
        ...Object.fromEntries(
          items.map(({ id, name }) => [
            'files_new_name[' + id + ']',
            checkedName(name),
          ]),
        ),
      });
      return true;
    }
    case 'trash':
      await write('/rb/delete', {
        ...fields(checkedIds(cmd.id)),
        pid: checkedId(cmd.cid, true),
        ignore_warn: '0',
        format: 'json',
      });
      return cmd.id;
    default:
      throw Error('Unknown file operation');
  }
}
