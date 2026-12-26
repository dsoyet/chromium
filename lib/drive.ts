import { API, id, parsePage } from './model.ts';

export type DriveCommand = { type: 'drive' } & (
  | { action: 'search'; cid: string; keyword: string; offset: number }
  | { action: 'mkdir'; cid: string; name: string }
  | { action: 'move' | 'copy'; id: string; cid: string }
  | { action: 'rename'; id: string; name: string }
  | { action: 'trash'; id: string }
);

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
    if (!response?.ok || !data)
      throw Error(
        form
          ? 'Write outcome unknown. Check 115 before retrying.'
          : '115 search failed',
      );
    if (!(data.state === true || data.state === 1 || data.success === true))
      throw Error(
        '115 rejected ' +
          cmd.action +
          ' (' +
          (data.errno ?? data.errcode ?? data.code ?? 'unknown') +
          ')',
      );
    return data;
  }
  const write = (path: string, form: Record<string, string>) =>
    send(new URL(path, API), form);
  switch (cmd.action) {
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
        limit: '100',
      }).toString();
      return parsePage(await send(url));
    }
    case 'mkdir': {
      const result = await write('/files/add', {
        pid: checkedId(cmd.cid, true),
        cname: checkedName(cmd.name),
      });
      return id(result.cid ?? result.data?.cid);
    }
    case 'move':
    case 'copy': {
      const fid = checkedId(cmd.id);
      const args: Record<string, string> = {
        fid,
        pid: checkedId(cmd.cid, true),
      };
      if (cmd.action === 'move')
        args.conflict_policy = JSON.stringify({
          [fid]: { action: 'keep_both' },
        });
      await write('/files/' + cmd.action, args);
      return true;
    }
    case 'rename':
      await write('/files/batch_rename', {
        ['files_new_name[' + checkedId(cmd.id) + ']']: checkedName(cmd.name),
      });
      return cmd.id;
    case 'trash':
      await write('/rb/delete', { fid: checkedId(cmd.id) });
      return cmd.id;
    default:
      throw Error('Unknown file operation');
  }
}
