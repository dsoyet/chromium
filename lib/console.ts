import { flattenDirectory, type FlattenOptions } from './flatten';
import { checkedName } from './drive';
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
  async function list(cid: string, keyword?: string, parentId?: string) {
    const entries: Item[] = [];
    while (true) {
      const offset = entries.length;
      const page = await request<PageData>(
        keyword === undefined
          ? { type: 'explorer:list', cid, offset, limit: 200 }
          : { type: 'drive', action: 'search', cid, keyword, offset },
      );
      if (keyword === undefined && (page.path.at(-1)?.cid ?? '0') !== cid)
        throw Error('Directory ID mismatch');
      if (parentId !== undefined && (page.path.at(-2)?.cid ?? '0') !== parentId)
        throw Error('Directory parent changed');
      entries.push(...page.data.map(item));
      if (entries.length >= page.count) return entries;
      if (!page.data.length) throw Error('Incomplete listing');
    }
  }
  async function walk(path: string, names = parts(path)) {
    const stack = path.startsWith('/') ? [root] : [...cwd];
    for (const name of names) {
      if (name === '.') continue;
      if (name === '..') {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const next = match(await list(stack.at(-1)!.id), name);
      if (!next?.directory) throw Error('Directory not found: ' + name);
      stack.push(next);
    }
    return stack;
  }
  async function lookup(path: string) {
    const names = parts(path);
    const name = names.pop();
    if (!name || name === '.' || name === '..')
      throw Error('Expected a file or directory name');
    const parent = await walk(path, names);
    const cid = parent.at(-1)!.id;
    const entries = await list(cid);
    const entry = match(entries, name);
    if (path.endsWith('/') && entry && !entry.directory)
      throw Error('Not a directory: ' + path);
    return { parent, cid, name, entries, entry };
  }
  async function source(path: string) {
    const src = await lookup(path);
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
  async function destination(path: string, original: string) {
    const last = parts(path).at(-1);
    let folder;
    if (!last || last === '.' || last === '..' || path.endsWith('/')) {
      folder = await walk(path);
    } else {
      const target = await lookup(path);
      if (!target.entry?.directory) return { ...target, folder: target.parent };
      folder = [...target.parent, target.entry];
    }
    const cid = folder.at(-1)!.id;
    return { folder, cid, name: original, entries: await list(cid) };
  }
  const move = (id: string, cid: string) =>
    request({ type: 'drive', action: 'move', id, cid });
  const rename = (id: string, name: string) =>
    request({ type: 'drive', action: 'rename', id, name });
  const trash = (id: string) => request({ type: 'drive', action: 'trash', id });
  async function transfer(src: string, dest: string, copy: boolean) {
    const from = await source(src);
    const file = from.entry;
    if (copy && file.directory) throw Error('Expected a file');
    const { folder, cid, name, entries } = await destination(dest, file.name);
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
      await request({ type: 'drive', action: 'copy', id, cid: copyParent });
      const added = match(await list(copyParent), file.name);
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
    } else if (cid !== from.cid) {
      await move(id, cid);
    }
    if (name !== file.name) await rename(id, name);
    if (stage) {
      await move(id, cid);
      if (!(await list(stage.id)).length) await trash(stage.id);
    }
    if (match(await list(cid), name)?.id !== id)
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
      paths.set(
        parentId,
        path.at(-1)?.cid === parentId
          ? '/' +
              path
                .filter((p) => p.cid !== '0')
                .map((p) => p.name)
                .join('/')
          : '-',
      );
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
        Object.entries(options).some(
          ([key, value]) =>
            !['dryRun', 'overwrite', 'raw'].includes(key) ||
            typeof value !== 'boolean',
        )
      )
        throw Error('Expected boolean dryRun, overwrite or raw options');
      const target = await walk(path);
      const result = await flattenDirectory(target, options, {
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
      return present(await list((await walk(path)).at(-1)!.id), options, table);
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
      const { entry } = await source(path);
      await trash(entry.id);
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
      return present(await list(cwd.at(-1)!.id, keyword), options, searchTable);
    },
  };
}
