import { AsyncLocalStorage } from 'node:async_hooks';
import { modelsOff, noting } from './unasked.ts';
import { createClient } from '@redis/client';
import { log } from '../log.ts';

/*
 * Answers fetched from elsewhere (MangaDex, for now) are kept a while: in Redis when the server has
 * one (REDIS_URL), so they outlast a restart, or else in this process's memory. Redis not answering
 * never stops a reader: the answer is fetched again instead, and a warning logged.
 */

/** Each key in Redis starts with this, so Breader's are easy to tell apart from anything else's. */
const PREFIX = 'breader:';
/** Redis answers in well under a millisecond, so a command taking longer than this counts as unanswered. */
const WAIT = 500;
/** How long the first commands wait for Redis to connect when the server starts. */
const FIRST = 2_000;
const MINUTE = 60_000;
/**
 * Redis's room, set each time it connects, as it forgets on a restart: what infra/compose.yml asks
 * for, here too, so a laptop running an older compose.yml gets it with the image.
 */
const ROOM = '1gb';

/** Answers kept by key, each for so many milliseconds. */
export interface Store {
  /** What's kept under the key, or undefined when nothing is (or the store can't say). */
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, ttl: number): Promise<void>;
  /** A way off (R2, lib/answers.ts): each kind keeps its own in memory in front of it (near()). */
  readonly far?: boolean;
}

/** Redis, which the server lets go of when it stops. */
export interface Redis extends Store {
  /** Runs an atomic Lua script; keys are prefixed with `breader:`. Returns null when Redis is away. */
  eval(script: string, keys: string[], args: string[]): Promise<unknown | null>;
  /** Whether it answers now. */
  up(): Promise<boolean>;
  close(): Promise<void>;
}

/** Narrow a Store to Redis when it supports atomic Lua scripts. */
export function isRedis(store: Store | null | undefined): store is Redis {
  return Boolean(store && typeof (store as Partial<Redis>).eval === 'function');
}

let room = Infinity;

/**
 * How big each MemoryStore made from now on may grow, in characters of its answers as JSON; null:
 * as many answers as it's given room for, whatever their size. The fallback sets it (api.ts): it
 * has no Redis, so every answer is kept in its 512 MB, and a count alone let them fill it.
 */
export function memoryRoom(chars: number | null): void {
  room = chars ?? Infinity;
}

/**
 * In this process's memory, up to `max` answers, those used longest ago going first. With
 * memoryRoom set, up to that size too, each answer measured as it's kept.
 */
export class MemoryStore implements Store {
  private items = new Map<string, { value: unknown; until: number; size: number }>();
  private readonly max: number;
  private readonly room = room;
  private total = 0;
  constructor(max: number) {
    this.max = max;
  }

  /** How much is kept: answers, and their size (0 when it isn't measured). */
  get size() {
    return { answers: this.items.size, chars: this.total };
  }

  private drop(key: string) {
    const had = this.items.get(key);
    if (!had) return;
    this.total -= had.size;
    this.items.delete(key);
  }

  async get(key: string): Promise<unknown> {
    const hit = this.items.get(key);
    if (!hit) return undefined;
    if (hit.until <= Date.now()) {
      this.drop(key);
      return undefined;
    }
    // Most recently used goes last, so the oldest go first.
    this.items.delete(key);
    this.items.set(key, hit);
    return hit.value;
  }

  async set(key: string, value: unknown, ttl: number): Promise<void> {
    this.drop(key);
    let size = 0;
    if (this.room !== Infinity) size = key.length + (JSON.stringify(value)?.length ?? 0);
    this.items.set(key, { value, until: Date.now() + ttl, size });
    this.total += size;
    // An answer bigger than the room goes too: it isn't kept.
    while (this.items.size > 0 && (this.items.size > this.max || this.total > this.room)) this.drop(this.items.keys().next().value!);
  }
}

/** Memory first, then the shared store; what's kept goes in both, so answers hold with Redis away. Kept in memory a day at most once read back. */
export function both(near: Store, far: Store): Store {
  return {
    async get(key) {
      const hit = await near.get(key);
      if (hit !== undefined) return hit;
      const got = await far.get(key);
      if (got !== undefined) await near.set(key, got, 24 * 3_600_000);
      return got;
    },
    async set(key, value, ttl) {
      await near.set(key, value, ttl);
      await far.set(key, value, ttl).catch(() => {});
    },
  };
}

/**
 * Where a kind's answers go: the shared store when there's one, with up to `max` kept in memory in
 * front when it's a way off; or else memory alone.
 */
export function near(store: Store | null | undefined, max: number): Store {
  if (!store) return new MemoryStore(max);
  if (store.far) return both(new MemoryStore(max), store);
  return store;
}

/** Redis at the URL, kept as JSON text. Connects in the background, and again whenever it drops. */
export function connectRedis(url: string): Redis {
  let warned = 0;
  /** Says Redis isn't answering, once a minute at most however often it's tried meanwhile. */
  function trouble(err: unknown) {
    const now = Date.now();
    if (now - warned < MINUTE) return;
    warned = now;
    log.warn({ err }, 'Redis isn’t answering, so answers are fetched again instead of kept');
  }

  const client = createClient({
    url,
    // While it's not connected, a command fails at once instead of waiting for Redis to come back.
    disableOfflineQueue: true,
    commandOptions: { timeout: WAIT },
    socket: { connectTimeout: 2_000, reconnectStrategy: (tries) => Math.min(tries * 500, 5_000) },
  });
  client.on('error', trouble);
  client.on('ready', () => {
    log.info('Redis connected');
    // A Redis that doesn't allow it (a hosted one) keeps its own.
    client.configSet('maxmemory', ROOM).catch((err: unknown) => log.warn({ err }, 'Redis’s room couldn’t be set'));
  });
  const connecting = client.connect().catch(trouble);
  // Commands wait for the first connection, a moment at most, so what was kept before a restart
  // is used from the start.
  const started = Promise.race([connecting, new Promise((done) => setTimeout(done, FIRST))]);

  return {
    async get(key) {
      await started;
      try {
        const text = await client.get(PREFIX + key);
        if (text === null) return undefined;
        return JSON.parse(text);
      } catch (err) {
        trouble(err);
        return undefined;
      }
    },

    async set(key, value, ttl) {
      await started;
      try {
        await client.set(PREFIX + key, JSON.stringify(value), { expiration: { type: 'PX', value: ttl } });
      } catch (err) {
        trouble(err);
      }
    },

    async eval(script, keys, args) {
      await started;
      try {
        const prefixed = keys.map((k) => PREFIX + k);
        return await client.eval(script, { keys: prefixed, arguments: args });
      } catch (err) {
        trouble(err);
        return null;
      }
    },

    async up() {
      try {
        await client.ping();
        return true;
      } catch {
        return false;
      }
    },

    async close() {
      // Already let go of when the server is told twice to stop.
      if (client.isOpen) client.destroy();
    },
  };
}

/** An answer kept on past its time (Memo's keep), and when it was fetched. */
interface Aged {
  '@at': number;
  v: unknown;
  /** Made without a model's word (lib/unasked.ts): past its time for readers. */
  '@unasked'?: true;
}

const isAged = (x: unknown): x is Aged => typeof x === 'object' && x !== null && '@at' in x && 'v' in x;

/** Where answers are kept for good, on the laptop (lib/archive.ts): every answer fetched, and given when a site won't answer. */
export interface Archived {
  /** unasked: made without a model's word (lib/unasked.ts). */
  keep(kind: string, key: string, v: unknown, unasked?: boolean): void;
  find(kind: string, key: string): Promise<{ at: number; v: unknown; unasked?: true } | undefined>;
}

let archive: Archived | null = null;

/** Every Memo's answers go to the archive from now on (api.ts); null stops it. */
export function archiveTo(a: Archived | null): void {
  archive = a;
}

/** Answers that go stale sooner (MangaDex's page addresses) aren't worth keeping for good. */
const ARCHIVE_PAST = 3_600_000;

/** Inside freshly(): an answer past its time is fetched again and waited for, not shown as it is. */
const sure = new AsyncLocalStorage<boolean>();

/** Runs fn with every answer it asks for up to date, fetched again where it's past its time (manga/prefetch.ts). */
export function freshly<T>(fn: () => Promise<T>): Promise<T> {
  return sure.run(true, fn);
}

/**
 * Answers of one kind, kept in a store a while, and asked once however many want one at the same
 * time. In Redis a key reads breader:<kind>:<key>.
 *
 * With `keep` longer than `ttl`, an answer past its time is kept on until `keep` and still given
 * straight away, while it's fetched again behind it: no one waits for what was asked lately. One
 * gone from the store but in the archive (lib/archive.ts) is given straight away the same way, so
 * what the manga walk saved (manga/walk.ts) opens at once however long ago it was. One made without
 * a model's word (left out in background work, or too slow, lib/unasked.ts), here or in the archive,
 * is past its time for the next reader to ask: they have it at once, and it's made again behind them.
 */
/** Whether a request returned an unasked or stale answer (routes/manga.ts shortens edge cache TTL). */
const roughBox = new AsyncLocalStorage<{ rough: boolean }>();

/** Marks the current request's answer as rough (unasked or stale, refreshing behind). */
export function markRough(): void {
  const box = roughBox.getStore();
  if (box) box.rough = true;
}

/** Runs fn and says whether any Memo served a rough (unasked or stale) answer while building it. */
export async function trackRough<T>(fn: () => Promise<T>): Promise<{ value: T; rough: boolean }> {
  const box = { rough: false };
  const value = await roughBox.run(box, fn);
  return { value, rough: box.rough };
}

/** Whether what an ask made lacks a model's word or returned stale data. */
interface Note {
  missed: boolean;
  rough: boolean;
}

export class Memo<T> {
  /** Asks under way: whether they're fresh, made with models left out, and whether a model's word was missed. */
  private going = new Map<string, { value: Promise<T>; fresh: boolean; off: boolean; note: Note }>();
  /** Answers past their time being fetched again behind what's kept. */
  private refreshing = new Set<string>();
  private readonly store: Store;
  private readonly kind: string;
  private readonly ttl: number;
  private readonly keep: number;
  /** Kept for good in the archive: not for what holds only for one install of a site (Suwayomi's own ids). */
  private readonly archived: boolean;
  constructor(store: Store, kind: string, ttl: number, keep = ttl, archived = true) {
    this.store = store;
    this.kind = kind;
    this.ttl = ttl;
    this.keep = Math.max(ttl, keep);
    this.archived = archived;
  }

  /** What's kept, or else make()'s answer, which is then kept. fresh: make()'s, whatever's kept. */
  get(key: string, make: () => Promise<T>, fresh = false): Promise<T> {
    const going = this.going.get(key);
    // Already being asked: shared, unless this one needs it fresh and that one may bring what's kept.
    if (going) {
      if (going.fresh) return this.join(key, make, going);
      if (!fresh) return this.join(key, make, going);
    }
    const note: Note = { missed: false, rough: false };
    const value = this.load(key, make, fresh, note);
    this.going.set(key, { value, fresh, off: modelsOff(), note });
    const done = () => {
      if (this.going.get(key)?.value === value) this.going.delete(key);
    };
    value.then(done, done);
    return value;
  }

  /**
   * A reader sharing an ask made with models left out: if that one missed a model's word, it's made
   * again behind them, as it would be had it been kept first.
   */
  private join(key: string, make: () => Promise<T>, going: { value: Promise<T>; off: boolean; note: Note }): Promise<T> {
    const callerBox = roughBox.getStore();
    return going.value.then((val) => {
      if (going.off && !modelsOff() && going.note.missed) {
        this.refresh(key, make);
      }
      if (callerBox && (going.note.rough || going.note.missed)) {
        callerBox.rough = true;
      }
      return val;
    });
  }

  /** What's kept for the key, if anything, without asking. */
  async peek(key: string): Promise<T | undefined> {
    const kept = await this.kept(key);
    if (kept === undefined) return undefined;
    return kept.value;
  }

  /** What's kept for the key, if anything, whether it was made without a model's word, and when it was made (null: not known). */
  async kept(key: string): Promise<{ value: T; unasked: boolean; at: number | null } | undefined> {
    const kept = await this.store.get(this.name(key));
    if (kept === undefined) return undefined;
    if (isAged(kept)) return { value: kept.v as T, unasked: kept['@unasked'] === true, at: kept['@at'] };
    return { value: kept as T, unasked: false, at: null };
  }

  /** Keeps an answer found some other way (a series that came in a search). */
  set(key: string, value: T): void {
    this.archive(key, value);
    void this.put(key, value);
  }

  private async load(key: string, make: () => Promise<T>, fresh: boolean, note: Note): Promise<T> {
    if (!fresh) {
      const kept = await this.store.get(this.name(key));
      // Kept before there was a keep, or without one: as it is.
      if (kept !== undefined && !isAged(kept)) return kept as T;
      if (isAged(kept)) {
        const value = kept.v as T;
        if (kept['@unasked'] === true) note.missed = true;
        if (!this.old(kept)) return value;
        if (sure.getStore()) {
          // Fetched again and waited for; if that fails, what was kept will still do.
          try {
            return await this.fetch(key, make, note);
          } catch {
            note.rough = true;
            markRough();
            return value;
          }
        }
        note.rough = true;
        markRough();
        this.refresh(key, make);
        return value;
      }
      // Gone from the store but kept for good: given at once too, and fetched again behind it.
      if (!sure.getStore()) {
        const saved = await this.saved(key);
        if (saved) {
          const unasked = saved.unasked === true;
          void this.put(key, saved.v as T, saved.at, unasked).catch(() => {});
          const aged: Aged = { '@at': saved.at, v: saved.v };
          if (unasked) {
            aged['@unasked'] = true;
            note.missed = true;
          }
          if (this.old(aged)) {
            note.rough = true;
            markRough();
            this.refresh(key, make);
          }
          return saved.v as T;
        }
      }
    }
    return this.fetch(key, make, note);
  }

  /** Whether a kept answer is past its time here: one made without a model's word is, for readers. */
  private old(kept: Aged): boolean {
    if (Date.now() - kept['@at'] > this.ttl) return true;
    return kept['@unasked'] === true && !modelsOff();
  }

  /** What the archive kept for the key, for kinds worth keeping for good. */
  private async saved(key: string): Promise<{ at: number; v: unknown; unasked?: true } | undefined> {
    if (!this.archived || this.keep < ARCHIVE_PAST) return undefined;
    return archive?.find(this.kind, key).catch(() => undefined);
  }

  /** Fetches an answer again behind what's kept, once however many find it past its time. */
  private refresh(key: string, make: () => Promise<T>) {
    if (this.refreshing.has(key)) return;
    this.refreshing.add(key);
    this.fetch(key, make)
      .catch(() => {})
      .finally(() => this.refreshing.delete(key));
  }

  /**
   * make()'s answer, kept, and archived. A failure isn't kept: make() throws past this, unless the
   * archive has an answer from before, which does instead.
   */
  private async fetch(key: string, make: () => Promise<T>, note: Note = { missed: false, rough: false }): Promise<T> {
    let made: { value: T; missed: boolean };
    try {
      made = await noting(make);
    } catch (err) {
      const kept = await this.saved(key);
      if (kept) {
        note.rough = true;
        markRough();
        return kept.v as T;
      }
      throw err;
    }
    note.missed = made.missed;
    if (made.missed) {
      note.rough = true;
      markRough();
    }
    this.archive(key, made.value, made.missed);
    await this.put(key, made.value, Date.now(), made.missed);
    return made.value;
  }

  private archive(key: string, value: T, unasked = false) {
    if (this.archived && this.keep >= ARCHIVE_PAST) archive?.keep(this.kind, key, value, unasked);
  }

  /** at: when it was fetched, if not now (one read back from the archive); unasked: made without a model's word. */
  private put(key: string, value: T, at = Date.now(), unasked = false): Promise<void> {
    if (this.keep > this.ttl) {
      const aged: Aged = { '@at': at, v: value };
      if (unasked) aged['@unasked'] = true;
      return this.store.set(this.name(key), aged, this.keep);
    }
    // Made without a model, with nowhere to say so: not kept, so a reader's ask makes it again.
    if (unasked) return Promise.resolve();
    return this.store.set(this.name(key), value, this.ttl);
  }

  private name(key: string): string {
    return `${this.kind}:${key}`;
  }
}
