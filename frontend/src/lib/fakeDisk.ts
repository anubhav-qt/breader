/*
 * A pretend IndexedDB for tests, under idb-keyval, that can fail at any step:
 *   vi.mock('idb-keyval', async () => (await import('../lib/fakeDisk')).keyval);
 */

interface Fake {
  disk: Map<string, unknown>;
  broken: { open: boolean; read: boolean | string[]; write: Error | null };
  connections: { count: number };
}
// One for the whole test, though a page opened again (vi.resetModules) loads this file again.
const shared = globalThis as { breaderFakeDisk?: Fake };
shared.breaderFakeDisk ??= { disk: new Map(), broken: { open: false, read: false, write: null }, connections: { count: 0 } };

/**
 * `disk` is what's on it. `broken` is what fails now: opening it, every read or those of some keys,
 * and writes, with the error given. `connections` counts those made.
 */
export const { disk, broken, connections } = shared.breaderFakeDisk;

export function mend() {
  disk.clear();
  Object.assign(broken, { open: false, read: false, write: null });
  connections.count = 0;
}

export const FULL = Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });

type Db = (mode: string, step: () => unknown) => Promise<unknown>;

const readable = (key: string) => {
  if (broken.read === true || (Array.isArray(broken.read) && broken.read.includes(key))) throw new Error(`${key} can’t be read`);
};

export const keyval = {
  createStore: (): Db => {
    connections.count += 1;
    return async (_mode, step) => {
      if (broken.open) throw new Error('The database won’t open');
      return step();
    };
  },
  get: async (key: string, db: Db) => db('readonly', () => {
    readable(key);
    return structuredClone(disk.get(key));
  }),
  setMany: async (entries: Array<[string, unknown]>, db: Db) => db('readwrite', () => {
    if (broken.write) throw broken.write;
    for (const [key, value] of entries) disk.set(key, structuredClone(value));
  }),
  del: async (key: string, db: Db) => db('readwrite', () => { disk.delete(key); }),
  clear: async (db: Db) => db('readwrite', () => { disk.clear(); }),
};

/** A pretend localStorage. */
export function fakeLocal() {
  const kept = new Map<string, string>();
  return {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => { kept.set(k, v); },
    removeItem: (k: string) => { kept.delete(k); },
    clear: () => { kept.clear(); },
  };
}
