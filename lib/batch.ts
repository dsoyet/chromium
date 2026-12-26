import { AccessLimit, batchSize, type DriveCommand } from './drive';

type Write = { id: string } & (
  | { action: 'move' | 'copy'; cid: string; name: string }
  | { action: 'rename'; cid: string; name: string }
  | { action: 'trash'; cid: string }
);
type Job = {
  write: Write;
  resolve: (batched: boolean) => void;
  reject: (error: unknown) => void;
};

// Coalesce independent Console calls ready in the same turn. Callers still
// verify their own item after the shared write and retain separate promises.
export function batchWrites(send: (command: DriveCommand) => Promise<unknown>) {
  let pending: Job[] = [];
  async function flush() {
    const jobs = pending;
    pending = [];
    const groups = new Map<string, Job[]>();
    const sources = new Map<string, string>();
    const destinations = new Set<string>();
    for (const job of jobs) {
      const w = job.write;
      const dest = w.action === 'trash' ? undefined : w.cid + '/' + w.name;
      const previous = sources.get(w.id);
      if (
        (previous && !(previous === 'copy' && w.action === 'copy')) ||
        (dest && destinations.has(dest))
      ) {
        job.reject(Error('Conflicting simultaneous writes'));
        continue;
      }
      sources.set(w.id, w.action);
      if (dest) destinations.add(dest);
      const key = w.action + w.cid;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(job);
    }
    for (const group of groups.values()) {
      for (let i = 0; i < group.length; i += batchSize) {
        const part = group.slice(i, i + batchSize);
        const first = part[0]!.write;
        const ids = part.map((j) => j.write.id);
        const id = ids.length === 1 ? ids[0]! : ids;
        try {
          if (first.action === 'rename') {
            const items = part.map(({ write }) => {
              if (write.action !== 'rename') throw Error('Invalid rename');
              return { id: write.id, name: write.name };
            });
            await send({ type: 'drive', action: 'renames', items });
          } else if (first.action === 'trash') {
            await send({ type: 'drive', action: 'trash', cid: first.cid, id });
          } else {
            await send({
              type: 'drive',
              action: first.action,
              id,
              cid: first.cid,
            });
          }
          for (const job of part) job.resolve(part.length > 1);
        } catch (error) {
          if (error instanceof AccessLimit) {
            for (const job of jobs) job.reject(error);
            return;
          }
          // A failed batch may still have committed some items. Only the
          // individual post-write checks can confirm those results.
          for (const job of part) {
            if (part.length === 1) job.reject(error);
            else job.resolve(true);
          }
        }
      }
    }
  }
  return (write: Write) =>
    new Promise<boolean>((resolve, reject) => {
      if (!pending.length) queueMicrotask(() => void flush());
      pending.push({ write, resolve, reject });
    });
}
