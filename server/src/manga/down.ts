import { ApiError } from '../lib/errors.ts';
import type { Store } from '../lib/cache.ts';

/*
 * Copies whose pages stopped coming: a series on a source (sw:<source>:<address>) whose picture
 * the site didn't send (already tried twice, `page` in suwayomi.ts) is down for every reader at once,
 * kept in the shared store so every API copy knows. Its pages then fail at once (`manga_down`), and the app reads the series from its next best
 * copy (frontend books/down.ts). Pages kept on disk still come, as they never ask the site. Home's
 * leader tries one page of each an hour after it went down, then each hour, until it comes back.
 *
 * Only a site is down, never a copy for Breader's own Suwayomi being away (EngineAway): restarting, it
 * would put every copy being read down at once. Those marked just before it was seen away are cleared
 * once it answers again (forgive, called by suwayomi.ts).
 */

/** A copy down is tried again this long after it went down, or was last tried. */
export const RETRY_MS = 60 * 60_000;
/** How long one API copy goes by the list it read last. */
const FRESH_MS = 15_000;
/** The list is kept this long after its last change. */
const KEPT_MS = 30 * 24 * 60 * 60_000;
const KEY = 'manga:v1:down';

/** A copy down: since when, the page that failed last (tried again), and when it was last tried. */
export interface DownPlace {
  since: number;
  chapter: string;
  n: number;
  tried: number;
}

export type DownList = Record<string, DownPlace>;

/** Breader's own Suwayomi didn't answer: no site's fault, so no copy goes down for it. */
export class EngineAway extends ApiError {}

export interface Down {
  /** A picture fetched from the site, watched: thrown at once while its copy is down. */
  fetching<T>(chapterId: string, n: number, fetch: () => Promise<T>): Promise<T>;
  /** The copies down now. */
  places(): Promise<string[]>;
  /** Tries each copy down that's due once more (try: one page, fetched from the site); clears those that answer. */
  check(attempt: (chapterId: string, n: number) => Promise<unknown>): Promise<void>;
  /** Clears every copy marked down since then (ms): Suwayomi was going away, not their sites. */
  forgive(since: number): Promise<void>;
}

/** The copy a source's chapter is read in: sw:<source>:<address>:<chapter> → sw:<source>:<address>. Null for others. */
export function placeOf(chapterId: string): string | null {
  if (!chapterId.startsWith('sw:')) return null;
  const parts = chapterId.split(':');
  if (parts.length < 4) return null;
  return parts.slice(0, 3).join(':');
}

/** Whether a failure says the site didn't send the picture (not our own pacing, not a page that isn't there). */
export function siteFailed(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e instanceof EngineAway) return false;
  if (e.code === 'manga_unreachable') return true;
  if (e.code === 'manga_source_down') return true;
  return false;
}

const isDownError = () => new ApiError(503, 'manga_down', 'That copy isn’t answering just now. Its next best copy reads instead.');

export function makeDown(store: Store | null, now = () => Date.now()): Down {
  let list: DownList = {};
  let readAt = -Infinity;
  /** Copies being tried again: their pictures go to the site. */
  const trying = new Set<string>();

  async function read(fresh = false): Promise<DownList> {
    if (!store) return list;
    if (!fresh && now() - readAt < FRESH_MS) return list;
    try {
      const got = await store.get(KEY);
      if (got && typeof got === 'object') list = got as DownList;
      else list = {};
      readAt = now();
    } catch {
      // The store is away: the list read last.
    }
    return list;
  }

  async function write(next: DownList) {
    list = next;
    readAt = now();
    if (!store) return;
    try {
      await store.set(KEY, next, KEPT_MS);
    } catch {
      // The store is away: this API copy alone knows.
    }
  }

  async function markDown(place: string, chapterId: string, n: number) {
    const current = await read(true);
    if (current[place]) return;
    const t = now();
    await write({ ...current, [place]: { since: t, chapter: chapterId, n, tried: t } });
  }

  async function clear(place: string) {
    const current = await read(true);
    if (!current[place]) return;
    const next = { ...current };
    delete next[place];
    await write(next);
  }

  return {
    async fetching(chapterId, n, fetch) {
      const place = placeOf(chapterId);
      if (!place) return fetch();
      const current = await read();
      if (current[place] && !trying.has(place)) throw isDownError();
      try {
        return await fetch();
      } catch (e) {
        if (siteFailed(e)) await markDown(place, chapterId, n);
        throw e;
      }
    },

    async places() {
      return Object.keys(await read());
    },

    async check(attempt) {
      const current = await read(true);
      for (const [place, d] of Object.entries(current)) {
        if (now() - d.tried < RETRY_MS) continue;
        trying.add(place);
        let back = false;
        try {
          await attempt(d.chapter, d.n);
          back = true;
        } catch (e) {
          // Suwayomi is away, so nothing was learnt of any site: all of them wait for the next check.
          if (e instanceof EngineAway) return;
        } finally {
          trying.delete(place);
        }
        if (back) {
          await clear(place);
          continue;
        }
        const latest = await read(true);
        if (!latest[place]) continue;
        await write({ ...latest, [place]: { ...latest[place], tried: now() } });
      }
    },

    async forgive(since) {
      const current = await read(true);
      const marked = Object.entries(current);
      const left = marked.filter(([, d]) => d.since < since);
      if (left.length === marked.length) return;
      await write(Object.fromEntries(left));
    },
  };
}
