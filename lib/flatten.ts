import { pause } from './backend';
import type { Item } from './console';

export interface FlattenOptions<R extends boolean = boolean> {
  overwrite?: boolean;
  dryRun?: boolean;
  raw?: R;
}

interface Operations {
  list(id: string, parentId?: string): Promise<Item[]>;
  match(entries: Item[], name: string): Item | undefined;
  move(id: string, cid: string): Promise<unknown>;
  rename(id: string, name: string): Promise<unknown>;
  trash(id: string): Promise<unknown>;
  protectedDirectory(id: string): boolean;
}

type Step = { item: Item; parent: string; path: string };
type Action = {
  action: 'move' | 'overwrite' | 'skip' | 'remove' | 'error';
  path: string;
  id: string;
  replacedId?: string;
  reason?: string;
};

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function flattenDirectory(
  stack: Item[],
  options: FlattenOptions,
  ops: Operations,
) {
  const target = stack.at(-1)!.id;
  const prefix = stack
    .slice(1)
    .map((d) => '/' + d.name)
    .join('');
  const dryRun = options.dryRun === true;
  const actions: Action[] = [];
  const result = {
    target: prefix || '/',
    dryRun,
    moved: 0,
    overwritten: 0,
    removed: 0,
    skipped: 0,
    failed: 0,
    actions,
  };
  const files: Step[] = [];
  const folders: Step[] = [];
  const retained = new Set<string>();
  const seen = new Set(stack.map((d) => d.id));
  const log = (line: string) => {
    if (!options.raw) console.log((dryRun ? '[dry run] ' : '') + line);
  };
  function record(
    { item, path }: Step,
    action: Action['action'],
    reason?: string,
    replacedId?: string,
  ) {
    actions.push({ action, path, id: item.id, reason, replacedId });
    log(
      action +
        ' ' +
        path +
        (replacedId ? ' (replaces ' + replacedId + ')' : '') +
        (reason ? ' — ' + reason : ''),
    );
  }

  // Snapshot all pages before moving anything: mutations would shift later offsets.
  const entries = await ops.list(target);
  async function scan(parent: string, path: string, children: Item[]) {
    for (const item of children.sort(
      (a, b) => compare(a.name, b.name) || compare(a.id, b.id),
    )) {
      if (seen.has(item.id)) throw Error('Repeated entry ID: ' + item.id);
      seen.add(item.id);
      const step = { item, parent, path: path + '/' + item.name };
      if (item.directory) {
        log('scan ' + step.path);
        await scan(item.id, step.path, await ops.list(item.id, parent));
        folders.push(step);
      } else if (parent !== target) files.push(step);
    }
  }
  await scan(target, prefix, entries);

  // Space out recycle requests. Recheck emptiness after waiting, never before.
  let nextTrash = 0;
  async function recycle(id: string) {
    nextTrash = Date.now() + 1500;
    await ops.trash(id);
  }
  async function pace() {
    const wait = nextTrash - Date.now();
    if (wait > 0) await pause(wait);
  }

  async function relocate({ item, parent }: Step, old?: Item) {
    const { name, id } = item;
    if (old) await pace();
    // 115 can retain the original extension when a rename changes the suffix.
    const marker = 'Gallery-backup-' + crypto.randomUUID();
    const dot = name.lastIndexOf('.');
    const backup = marker + (dot > 0 ? name.slice(dot) : '');
    if (
      !(await ops.list(parent)).some(
        (e) => e.id === id && e.name === name && !e.directory,
      )
    )
      throw Error('Source changed');
    if (ops.match(await ops.list(target), name)?.id !== old?.id)
      throw Error('Destination changed');
    try {
      if (old) {
        await ops.rename(old.id, backup);
        const staged = await ops.list(target);
        if (ops.match(staged, backup)?.id !== old.id || ops.match(staged, name))
          throw Error('Cannot verify backup');
      }
      await ops.move(id, target);
      const after = await ops.list(target);
      if (ops.match(after, name)?.id !== id) throw Error('Cannot verify move');
      if (old) {
        if (ops.match(after, backup)?.id !== old.id)
          throw Error('Backup changed');
        await recycle(old.id);
      }
    } catch (error) {
      if (!old) throw error;
      // A lost response can mean a committed move. Never overwrite either version.
      try {
        const current = await ops.list(target);
        const dest = ops.match(current, name);
        if (
          !dest &&
          current.some((e) => e.id === old.id && e.name.startsWith(marker))
        ) {
          await ops.rename(old.id, name);
          if (ops.match(await ops.list(target), name)?.id !== old.id)
            throw Error('Cannot verify restore');
        } else if (dest?.id !== old.id) throw Error('Check both versions');
      } catch {
        throw Error(
          message(error) +
            '; check ' +
            (prefix + '/' + backup) +
            ' (ID ' +
            old.id +
            ')',
        );
      }
      throw error;
    }
  }

  for (const step of files) {
    const { item, parent } = step;
    try {
      const old = ops.match(entries, item.name);
      if (old && (old.directory || !options.overwrite)) {
        retained.add(parent);
        result.skipped++;
        record(
          step,
          'skip',
          old.directory ? 'Directory conflict' : 'File exists',
        );
        continue;
      }
      if (!dryRun) await relocate(step, old);
      if (old) {
        entries.splice(entries.indexOf(old), 1);
        result.overwritten++;
      }
      entries.push(item);
      result.moved++;
      record(step, old ? 'overwrite' : 'move', undefined, old?.id);
    } catch (error) {
      retained.add(parent);
      result.failed++;
      record(step, 'error', message(error));
    }
  }

  for (const step of folders) {
    const { item, parent } = step;
    if (retained.has(item.id) || ops.protectedDirectory(item.id)) {
      retained.add(parent);
      continue;
    }
    try {
      if (!dryRun) {
        await pace();
        if ((await ops.list(item.id, parent)).length)
          throw Error('Directory is no longer empty');
        await recycle(item.id);
      }
      result.removed++;
      record(step, 'remove');
    } catch (error) {
      retained.add(parent);
      result.failed++;
      record(step, 'error', message(error));
    }
  }
  return result;
}
