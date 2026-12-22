import { createStore, get, setMany, del, clear, type UseStore } from 'idb-keyval';

/*
 * Local persistence: books, reading positions and the library key live in this browser's IndexedDB.
 *
 * A read that fails is never the same as nothing saved: it throws, so no one saves an empty library
 * over the real one. What must not be lost to another tab (the library's lists, the sync's outbox)
 * goes in with `save`, which throws when it didn't reach the disk. A file goes in with `set`, which
 * keeps it in this tab's memory then, and says so.
 */

const connect = () => createStore('breader', 'kv');

/** Whether this browser ever kept anything here (localStorage): then a database that won't open is trouble, not a browser without one. */
const KEPT = 'breader.kept.v1';
/** Which reset the open tabs came after (localStorage). It changes with each one, and those open before it save nothing more. */
export const LIFE = 'breader.life.v1';
const life = readLocal<string | null>(LIFE, null);

/** Waits before each try to open the database, in milliseconds. */
const OPEN_TRIES = [0, 300, 1000];
let opened: Promise<UseStore | null> | null = null;

/** The database, or null in a browser that has none to give: everything stays in memory there, while the page is open. */
function database(): Promise<UseStore | null> {
  opened ??= open().catch((err) => {
    opened = null;
    throw err;
  });
  return opened;
}

async function open(): Promise<UseStore | null> {
  let trouble: unknown;
  for (const wait of OPEN_TRIES) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    const db = connect();
    try {
      await db('readonly', () => undefined);
      return db;
    } catch (err) {
      trouble = err;
    }
  }
  if (readLocal(KEPT, false)) throw trouble;
  return null;
}

/** Runs one step on the database, once more on a new connection if it fails: Safari drops them by itself. */
async function onDisk<T>(step: (db: UseStore) => Promise<T>): Promise<T> {
  const db = await database();
  try {
    return await step(db!);
  } catch (err) {
    if (isFull(err)) throw err;
    const again = connect();
    opened = Promise.resolve(again);
    return step(again);
  }
}

const memory = new Map<string, unknown>();

/** The device has no room left for it. */
export const isFull = (err: unknown) => err instanceof Error && err.name === 'QuotaExceededError';

/** The library was cleared here, perhaps by another tab, after this one opened: nothing of it is saved again. */
export class Cleared extends Error {
  constructor() {
    super('This library was closed on this device.');
  }
}
const wasCleared = () => readLocal<string | null>(LIFE, null) !== life;

async function write(entries: Array<[string, unknown]>) {
  await onDisk((db) => setMany(entries, db));
  if (!readLocal(KEPT, false)) writeLocal(KEPT, true);
}

/*
 * Safari on iPhone can refuse to put a Blob in IndexedDB, or keep one it can't read back after a
 * reload. So files go in as their bytes and come back out as a Blob. (Blobs stored before this
 * still read as they are.)
 */
interface Bytes { __bytes: ArrayBuffer; type: string }
const isBytes = (v: unknown): v is Bytes => typeof v === 'object' && v !== null && '__bytes' in v;

export const store = {
  /** What's kept under a key, undefined when nothing ever was. Throws when it can't be read. */
  async get<T>(key: string): Promise<T | undefined> {
    // Whatever the disk refused lives here, and is the latest value.
    if (memory.has(key)) return memory.get(key) as T;
    if (!(await database())) return undefined;
    const v = await onDisk((db) => get<unknown>(key, db));
    return (isBytes(v) ? new Blob([v.__bytes], { type: v.type }) : v) as T | undefined;
  },
  /** Like `get`, for what can be had again or done without: undefined when it can't be read. */
  async find<T>(key: string): Promise<T | undefined> {
    try {
      return await store.get<T>(key);
    } catch {
      return undefined;
    }
  },
  /** Keeps a file. Says whether it's on the disk: if not, it's only in this tab, until it closes. */
  async set(key: string, value: unknown): Promise<boolean> {
    if (wasCleared()) return false;
    try {
      if (await database()) {
        const stored = value instanceof Blob ? ({ __bytes: await value.arrayBuffer(), type: value.type } satisfies Bytes) : value;
        await write([[key, stored]]);
        memory.delete(key);
        return true;
      }
    } catch { /* use memory */ }
    memory.set(key, value);
    return false;
  },
  /** Saves lists other tabs change too, all of them or none. Throws when they aren't on the disk. */
  async save(entries: Record<string, unknown>): Promise<void> {
    if (wasCleared()) throw new Cleared();
    if (await database()) {
      await write(Object.entries(entries));
      return;
    }
    for (const [key, value] of Object.entries(entries)) memory.set(key, value);
  },
  async del(key: string): Promise<void> {
    memory.delete(key);
    try {
      if (await database()) await onDisk((db) => del(key, db));
    } catch { /* nothing to delete */ }
  },
  /** Empties it, and every tab open now saves nothing more of what it holds, this one too. */
  async clear(): Promise<void> {
    writeLocal(LIFE, crypto.randomUUID());
    memory.clear();
    try {
      if (await database()) await onDisk((db) => clear(db));
    } catch { /* nothing to clear */ }
  },
  wasCleared,
};

export function readLocal<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function writeLocal(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage blocked */ }
}

/** Empties this device's local storage, all but the given keys. */
export function clearLocal(keep: string[] = []) {
  try {
    const kept: Array<[string, string]> = [];
    for (const key of keep) {
      const value = localStorage.getItem(key);
      if (value !== null) kept.push([key, value]);
    }
    localStorage.clear();
    for (const [key, value] of kept) localStorage.setItem(key, value);
  } catch { /* storage blocked */ }
}
