import { AccessLimit, batchSize, type FileType } from './drive';
import type { Item } from './console';

export interface FlattenOptions<R extends boolean = boolean> {
  types?: readonly FileType[];
  discardOthers?: boolean;
  overwrite?: boolean;
  dryRun?: boolean;
  raw?: R;
}

interface Operations {
  byType(id: string, kind: FileType): Promise<Item[]>;
  list(id: string, parentId?: string): Promise<Item[]>;
  match(entries: Item[], name: string): Item | undefined;
  move(id: string | string[], cid: string): Promise<unknown>;
  rename(id: string, name: string): Promise<unknown>;
  trash(id: string | string[], cid: string): Promise<unknown>;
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
  const types = options.discardOthers === true ? options.types : undefined;
  const matching = new Map<string, Item>();
  if (types) {
    const direct = new Map(entries.map((e) => [e.id, e]));
    for (const item of entries) {
      if (seen.has(item.id) || item.parentId !== target)
        throw Error('Invalid target listing');
      seen.add(item.id);
      if (item.directory)
        folders.push({ item, parent: target, path: prefix + '/' + item.name });
    }
    for (const kind of types) {
      for (const item of await ops.byType(target, kind)) {
        const parent = item.parentId;
        if (item.directory || !parent) throw Error('Invalid typed file');
        const previous = matching.get(item.id);
        if (previous) {
          if (previous.name !== item.name || previous.parentId !== parent)
            throw Error('Source changed');
          continue;
        }
        matching.set(item.id, item);
        if (parent === target) {
          const original = direct.get(item.id);
          if (!original || original.directory || original.name !== item.name)
            throw Error('Destination changed');
          continue;
        }
        if (seen.has(item.id)) throw Error('Source changed');
        files.push({ item, parent, path: '[cid=' + parent + ']/' + item.name });
      }
    }
    files.sort(
      (a, b) =>
        compare(a.item.name, b.item.name) || compare(a.item.id, b.item.id),
    );
  } else await scan(target, prefix, entries);

  async function relocate({ item, parent }: Step, old?: Item) {
    const { name, id } = item;
    // 115 can retain the original extension when a rename changes the suffix.
    const marker = 'Gallery-backup-' + crypto.randomUUID();
    const dot = name.lastIndexOf('.');
    const backup = marker + (dot > 0 ? name.slice(dot) : '');
    if (
      !types &&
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
        await ops.trash(old.id, target);
      }
    } catch (error) {
      if (!old) throw error;
      const hint = '; check ' + prefix + '/' + backup + ' (ID ' + old.id + ')';
      if (error instanceof AccessLimit)
        throw new AccessLimit(error.message + hint);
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
      } catch (restoreError) {
        if (restoreError instanceof AccessLimit)
          throw new AccessLimit(restoreError.message + hint);
        throw Error(message(error) + hint);
      }
      throw error;
    }
  }

  // Duplicate basenames are ordered operations even when the target starts empty.
  const occupied = new Set(entries.map((e) => e.name));
  const conflicts = new Set<string>();
  for (const { item } of files) {
    if (occupied.has(item.name)) conflicts.add(item.name);
    occupied.add(item.name);
  }

  const errors = new Map<Step, string>();
  function failed(step: Step, error: unknown) {
    if (error instanceof AccessLimit) throw error;
    errors.set(step, message(error));
    retained.add(step.parent);
  }

  function listings() {
    const pages = new Map<string, Promise<Item[]>>();
    return (cid: string) => {
      if (!pages.has(cid)) pages.set(cid, ops.list(cid));
      return pages.get(cid)!;
    };
  }

  // Refresh each affected directory once per batch. A top-level success
  // response can omit individual items, and an error can follow a partial write.
  async function batch(steps: Step[], remove: boolean) {
    for (let i = 0; i < steps.length; i += batchSize) {
      const part = steps.slice(i, i + batchSize);
      const ready: Step[] = [];
      const sources = listings();
      const before = remove || types ? [] : await ops.list(target);
      for (const step of part) {
        const { item, parent } = step;
        try {
          if (types) {
            ready.push(step);
            continue;
          }
          if (remove) {
            if ((await ops.list(item.id, parent)).length)
              throw Error('Directory is no longer empty');
          } else {
            const source = await sources(parent);
            if (
              !source.some(
                (e) => e.id === item.id && !e.directory && e.name === item.name,
              )
            )
              throw Error('Source changed');
            if (ops.match(before, item.name))
              throw Error('Destination changed');
          }
          ready.push(step);
        } catch (error) {
          failed(step, error);
        }
      }
      if (!ready.length) continue;
      const ids = ready.map((step) => step.item.id);
      log((remove ? 'recycling directories: ' : 'moving files: ') + ids.length);
      let failure;
      try {
        if (remove) await ops.trash(ids, ready[0]!.parent);
        else await ops.move(ids, target);
      } catch (error) {
        if (error instanceof AccessLimit) throw error;
        failure = message(error);
      }
      const after = listings();
      for (const step of ready) {
        const cid = remove ? step.parent : target;
        try {
          if (types && failure !== undefined) throw Error(failure);
          const current = await after(cid);
          const ok = remove
            ? !current.some((e) => e.id === step.item.id)
            : ops.match(current, step.item.name)?.id === step.item.id;
          if (!ok)
            throw Error(
              failure ??
                'Cannot verify ' + (remove ? 'directory removal' : 'move'),
            );
        } catch (error) {
          failed(step, error);
        }
      }
    }
  }

  if (!dryRun)
    await batch(
      files.filter((s) => !conflicts.has(s.item.name)),
      false,
    );
  for (const step of files) {
    const { item, parent } = step;
    try {
      if (errors.has(step)) throw Error(errors.get(step));
      const conflict = conflicts.has(item.name);
      const old = conflict ? ops.match(entries, item.name) : undefined;
      if (types && conflict && errors.size)
        throw Error('Previous operation failed');
      if (
        old &&
        (old.directory ||
          !options.overwrite ||
          (types && !matching.has(old.id)))
      ) {
        retained.add(parent);
        result.skipped++;
        record(
          step,
          'skip',
          old.directory ? 'Directory conflict' : 'File exists',
        );
        continue;
      }
      if (conflict && !dryRun) await relocate(step, old);
      if (old) {
        entries.splice(entries.indexOf(old), 1);
        result.overwritten++;
      }
      if (conflict) entries.push(item);
      result.moved++;
      record(step, old ? 'overwrite' : 'move', undefined, old?.id);
    } catch (error) {
      failed(step, error);
      result.failed++;
      record(step, 'error', message(error));
    }
  }

  if (types && (result.failed || result.skipped)) return result;

  // Process deeper directories first. Keep the original postorder in the report.
  const levels = new Map<number, Step[]>();
  for (const step of folders) {
    const depth = step.path.split('/').length;
    if (!levels.has(depth)) levels.set(depth, []);
    levels.get(depth)!.push(step);
  }
  const removed = new Set<Step>();
  for (const depth of [...levels.keys()].sort((a, b) => b - a)) {
    const eligible = levels.get(depth)!.filter(({ item, parent }) => {
      if (!retained.has(item.id) && !ops.protectedDirectory(item.id))
        return true;
      retained.add(parent);
      return false;
    });
    if (!dryRun) {
      // The Web App supplies one parent ID per recycle request.
      const parents = new Map<string, Step[]>();
      for (const step of eligible) {
        if (!parents.has(step.parent)) parents.set(step.parent, []);
        parents.get(step.parent)!.push(step);
      }
      for (const siblings of parents.values()) await batch(siblings, true);
    }
    for (const step of eligible) if (!errors.has(step)) removed.add(step);
  }
  for (const step of folders) {
    if (removed.has(step)) {
      result.removed++;
      record(step, 'remove');
    } else if (errors.has(step)) {
      result.failed++;
      record(step, 'error', errors.get(step));
    }
  }
  return result;
}
