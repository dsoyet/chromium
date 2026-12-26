import { batchWrites } from './batch';
import { flattenDirectory, type FlattenOptions } from './flatten';
import { checkedName, fileTypes, type FileType } from './drive';
import type { Command } from './backend';
import { isFolder, type PageData, type FileItem } from './model';

function item(f: FileItem) {
  return {
    id: f.fid ?? f.cid!,
    name: f.n,
    directory: isFolder(f),
    sha: f.sha,
    size: f.size,
    modifiedAt: f.modifiedAt,
    parentId: f.fid ? (f.cid ?? f.pid) : f.pid,
  };
}
export type Item = ReturnType<typeof item>;
const root = item({ cid: '0', n: '', iv: 0, ec: 0 });

function match(entries: Item[], name: string) {
  const matches = entries.filter((e) => e.name === name);
  if (matches.length > 1) throw Error('Ambiguous path component: ' + name);
  return matches[0];
}

function parts(path: string) {
  if (typeof path !== 'string' || !path.length)
    throw Error('Expected a non-empty path');
  return path.split('/').filter(Boolean);
}

type Options<R extends boolean> = { raw?: R };

function present<T, R extends boolean, D>(
  data: T,
  options: Options<R> | undefined,
  display: (value: T) => D,
) {
  return (options?.raw ? data : display(data)) as R extends true ? T : D;
}

function sizeLabel(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024;
    i++;
  }
  return Number(bytes.toFixed(2)) + ' ' + units[i];
}

function table(entries: Item[], paths?: Map<string, string>) {
  console.table(
    entries.map((e) => ({
      Name: e.name,
      Type: e.directory ? 'dir' : 'file',
      Size: e.directory || e.size === undefined ? '-' : sizeLabel(e.size),
      Modified: e.modifiedAt ? new Date(e.modifiedAt).toLocaleString() : '-',
      ...(paths ? { Path: paths.get(e.parentId ?? '') ?? '-' } : {}),
    })),
  );
}

export function createConsole(request: <T>(command: Command) => Promise<T>) {
  let cwd = [root];
  const pwd = () => ({
    id: cwd.at(-1)!.id,
    path:
      '/' +
      cwd
        .slice(1)
        .map((d) => d.name)
        .join('/'),
  });
  async function list(
    cid: string,
    keyword?: string,
    parentId?: string,
    kind?: FileType,
  ) {
    const entries: Item[] = [];
    let total: number | undefined;
    while (true) {
      const offset = entries.length;
      const page = await request<PageData>(
        kind
          ? { type: 'drive', action: 'byType', cid, kind, offset }
          : keyword === undefined
            ? { type: 'explorer:list', cid, offset, limit: 1150 }
            : { type: 'drive', action: 'search', cid, keyword, offset },
      );
      if (keyword === undefined && (page.path.at(-1)?.cid ?? '0') !== cid)
        throw Error('Directory ID mismatch');
      if (parentId !== undefined && (page.path.at(-2)?.cid ?? '0') !== parentId)
        throw Error('Directory parent changed');
      if (kind) {
        total ??= page.count;
        if (page.count !== total || offset + page.data.length > total)
          throw Error('File count changed');
      }
      entries.push(...page.data.map(item));
      if (entries.length >= page.count) return entries;
      if (!page.data.length) throw Error('Incomplete listing');
    }
  }
  // Share only active reads across calls. A path resolution also keeps its own
  // snapshot until preflight ends. All post-write checks start a fresh read.
  const loading = new Map<string, Promise<Item[]>>();
  function read(cid: string, keyword?: string) {
    const key = keyword === undefined ? cid : cid + ':' + keyword;
    const active = loading.get(key);
    if (active) return active;
    const pending = list(cid, keyword).finally(() => {
      if (loading.get(key) === pending) loading.delete(key);
    });
    loading.set(key, pending);
    return pending;
  }
  function snapshot() {
    const pages = new Map<string, Promise<Item[]>>();
    return (cid: string) => {
      if (!pages.has(cid)) pages.set(cid, read(cid));
      return pages.get(cid)!;
    };
  }
  const write = batchWrites(async (cmd) => {
    try {
      return await request(cmd);
    } finally {
      loading.clear();
    }
  });
  async function walk(path: string, names = parts(path), get = snapshot()) {
    const stack = path.startsWith('/') ? [root] : [...cwd];
    for (const name of names) {
      if (name === '.') continue;
      if (name === '..') {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const next = match(await get(stack.at(-1)!.id), name);
      if (!next?.directory) throw Error('Directory not found: ' + name);
      stack.push(next);
    }
    return stack;
  }
  async function lookup(path: string, get = snapshot()) {
    const names = parts(path);
    const name = names.pop();
    if (!name || name === '.' || name === '..')
      throw Error('Expected a file or directory name');
    const parent = await walk(path, names, get);
    const cid = parent.at(-1)!.id;
    const entries = await get(cid);
    const entry = match(entries, name);
    if (path.endsWith('/') && entry && !entry.directory)
      throw Error('Not a directory: ' + path);
    return { parent, cid, name, entries, entry };
  }
  async function source(path: string, get = snapshot()) {
    const src = await lookup(path, get);
    if (!src.entry) throw Error('Not found: ' + path);
    const entry = src.entry;
    if (cwd.some((d) => d.id === entry.id))
      throw Error('Cannot modify the working directory or its ancestors');
    return { cid: src.cid, entry };
  }
  async function create(cid: string, name: string) {
    const id = await request<string>({
      type: 'drive',
      action: 'mkdir',
      cid,
      name,
    });
    if (!id || id === '0') throw Error('Missing new directory ID');
    return { id, name, parentId: cid };
  }
  async function destination(path: string, original: string, get: typeof read) {
    const last = parts(path).at(-1);
    let folder;
    if (!last || last === '.' || last === '..' || path.endsWith('/')) {
      folder = await walk(path, undefined, get);
    } else {
      const target = await lookup(path, get);
      if (!target.entry?.directory) return { ...target, folder: target.parent };
      folder = [...target.parent, target.entry];
    }
    const cid = folder.at(-1)!.id;
    return { folder, cid, name: original, entries: await get(cid) };
  }
  const move = (id: string | string[], cid: string) =>
    request({ type: 'drive', action: 'move', id, cid });
  const rename = (id: string, name: string) =>
    request({ type: 'drive', action: 'renames', items: [{ id, name }] });
  const trash = (id: string | string[], cid: string) =>
    request({ type: 'drive', action: 'trash', cid, id });
  async function transfer(src: string, dest: string, copy: boolean) {
    const get = snapshot();
    const from = await source(src, get);
    const file = from.entry;
    if (copy && file.directory) throw Error('Expected a file');
    const { folder, cid, name, entries } = await destination(
      dest,
      file.name,
      get,
    );
    if (folder.some((d) => d.id === file.id))
      throw Error('Cannot move a directory into itself');
    if (match(entries, name)) throw Error('Destination exists: ' + name);
    checkedName(name);
    // 115 copies under the original name and may silently skip a same-directory copy.
    const stage =
      copy && match(entries, file.name)
        ? await create(cid, 'Gallery-copy-' + crypto.randomUUID())
        : undefined;
    let id = file.id;
    if (copy) {
      const copyParent = stage?.id ?? cid;
      await write({ action: 'copy', id, cid: copyParent, name: file.name });
      const added = match(await read(copyParent), file.name);
      if (
        !added ||
        added.directory ||
        added.id === id ||
        added.size !== file.size ||
        added.sha !== file.sha ||
        entries.some((e) => e.id === added.id)
      )
        throw Error('Cannot identify copy. Check destination.');
      id = added.id;
      if (!stage && name === file.name) return { id, name, parentId: cid };
    } else if (cid !== from.cid) {
      await write({ action: 'move', id, cid, name: file.name });
      if (name !== file.name && !(await read(cid)).some((e) => e.id === id))
        throw Error('Cannot verify move before rename');
    }
    if (name !== file.name)
      await write({ action: 'rename', id, cid: stage?.id ?? cid, name });
    if (stage) {
      await write({ action: 'move', id, cid, name });
      if (!(await list(stage.id)).length) await trash(stage.id, cid);
    }
    if (match(await read(cid), name)?.id !== id)
      throw Error('Cannot verify result. Check destination.');
    return { id, name, parentId: cid };
  }
  async function searchTable(entries: Item[]) {
    const current = pwd();
    const paths = new Map([
      ['0', '/'],
      [current.id, current.path],
    ]);
    for (const { parentId } of entries) {
      if (!parentId || paths.has(parentId)) continue;
      // The listing API supplies breadcrumbs even with a single entry.
      const { path } = await request<PageData>({
        type: 'explorer:list',
        cid: parentId,
        offset: 0,
        limit: 1,
      });
      if (path.at(-1)?.cid !== parentId) {
        paths.set(parentId, '-');
        continue;
      }
      let prefix = '';
      for (const folder of path) {
        if (folder.cid === '0') continue;
        prefix += '/' + folder.name;
        paths.set(folder.cid, prefix);
      }
    }
    table(entries, paths);
  }

  return {
    async flatten<R extends boolean = false>(
      path: string | FlattenOptions<R> = '.',
      options: FlattenOptions<R> = {},
    ) {
      if (typeof path === 'object' && path !== null) {
        options = path;
        path = '.';
      }
      if (
        !options ||
        typeof options !== 'object' ||
        Array.isArray(options) ||
        Object.entries(options).some(([key, value]) =>
          key === 'types'
            ? !Array.isArray(value) ||
              !value.length ||
              [...value].some(
                (kind) =>
                  typeof kind !== 'string' || !Object.hasOwn(fileTypes, kind),
              )
            : !['dryRun', 'overwrite', 'raw', 'discardOthers'].includes(key) ||
              typeof value !== 'boolean',
        ) ||
        (options.types !== undefined) !== (options.discardOthers === true)
      )
        throw Error(
          'Expected boolean dryRun, overwrite, raw or discardOthers. Use a non-empty types array (video, image, archive) with discardOthers: true',
        );
      const settings = {
        ...options,
        types: options.types && [...new Set(options.types)],
      };
      const target = await walk(path);
      const result = await flattenDirectory(target, settings, {
        byType: (id, kind) => list(id, undefined, undefined, kind),
        list: (id, parentId) => list(id, undefined, parentId),
        move,
        rename,
        trash,
        match,
        protectedDirectory: (id) => cwd.some((d) => d.id === id),
      });
      return present(result, options, ({ actions, ...stats }) =>
        console.table([stats]),
      );
    },
    async pwd<R extends boolean = false>(options?: Options<R>) {
      return present(pwd(), options, (d) => d.path);
    },
    async ls<R extends boolean = false>(
      path: string | Options<R> = '.',
      options?: Options<R>,
    ) {
      if (typeof path === 'object' && path !== null) {
        options = path;
        path = '.';
      }
      const get = snapshot();
      return present(
        await get((await walk(path, undefined, get)).at(-1)!.id),
        options,
        table,
      );
    },
    async cd<R extends boolean = false>(path: string, options?: Options<R>) {
      cwd = await walk(path);
      return present(pwd(), options, (d) => d.path);
    },
    async mkdir<R extends boolean = false>(path: string, options?: Options<R>) {
      const { cid, name, entry } = await lookup(path);
      if (entry) throw Error('Destination exists: ' + name);
      return present(await create(cid, name), options, () =>
        console.log('Created ' + path),
      );
    },
    async mv<R extends boolean = false>(
      src: string,
      dest: string,
      options?: Options<R>,
    ) {
      return present(await transfer(src, dest, false), options, () =>
        console.log('Moved ' + src + ' -> ' + dest),
      );
    },
    async cp<R extends boolean = false>(
      src: string,
      dest: string,
      options?: Options<R>,
    ) {
      return present(await transfer(src, dest, true), options, () =>
        console.log('Copied ' + src + ' -> ' + dest),
      );
    },
    async rm<R extends boolean = false>(path: string, options?: Options<R>) {
      const { entry, cid } = await source(path);
      const batched = await write({ action: 'trash', cid, id: entry.id });
      if (batched && (await read(cid)).some((e) => e.id === entry.id))
        throw Error('Cannot verify trash: ' + path);
      return present(
        { id: entry.id, name: entry.name, trashed: true },
        options,
        () => console.log('Trashed ' + path),
      );
    },
    async find<R extends boolean = false>(
      keyword: string,
      options?: Options<R>,
    ) {
      if (typeof keyword !== 'string' || !keyword.trim())
        throw Error('Expected a search keyword');
      return present(await read(cwd.at(-1)!.id, keyword), options, searchTable);
    },
  };
}
