import { isGone } from '@breader/shared';
import { ApiError } from '../lib/errors.ts';
import type { Store } from '../lib/cache.ts';

/*
 * Copies whose pages stopped coming: a series on a source (sw:<source>:<address>) whose picture
 * the site didn't send (already tried twice, `page` in suwayomi.ts) is down for every reader at once,
 * kept in the shared store so every API copy knows. Its pages then fail at once (`manga_down`), and the app reads the series from its next best
 * copy (frontend books/down.ts). Pages kept on disk still come, as they never ask the site. Home's
 * leader tries one page of each an hour after it went down, then each hour, until it comes back: the
 * page that failed, then the first of another chapter its site lists now.
 *
 * Only a site is down, never a copy for Breader's own Suwayomi being away (EngineAway): restarting, it
 * would put every copy being read down at once. Those marked just before it was seen away are cleared
 * once it answers again (forgive, called by suwayomi.ts).
 *
 * A source taken away from everyone (isGone, shared) is never down: there's nothing to try again.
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

type Attempt = (chapterId: string, n: number) => Promise<unknown>;
type Listed = (place: string) => Promise<string[]>;

export interface Down {
  /** A picture fetched from the site, watched: thrown at once while its copy is down. */
  fetching<T>(chapterId: string, n: number, fetch: () => Promise<T>): Promise<T>;
  /** The copies down now. */
  places(): Promise<string[]>;
  /**
   * Tries each copy down that's due once more (attempt: one page, fetched from the site; listed: a
   * copy's chapters now, by id); clears those that answer. With many down a run outlasts the time
   * between two, so one asked for meanwhile does nothing.
   */
  check(attempt: Attempt, listed: Listed): Promise<void>;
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

/** The list without the copies on a source taken away. */
function withoutGone(list: DownList): DownList {
  return Object.fromEntries(Object.entries(list).filter(([place]) => !isGone(place)));
}

const isDownError = () => new ApiError(503, 'manga_down', 'That copy isn’t answering just now. Its next best copy reads instead.');

/** Whether what's asked came. Breader's own Suwayomi being away says nothing of it, so that's thrown on. */
async function comes(ask: () => Promise<unknown>): Promise<boolean> {
  try {
    await ask();
    return true;
  } catch (e) {
    if (e instanceof EngineAway) throw e;
    return false;
  }
}

export function makeDown(store: Store | null, now = () => Date.now()): Down {
  let list: DownList = {};
  let readAt = -Infinity;
  /** Copies being tried again: their pictures go to the site. */
  const trying = new Set<string>();
  /** A check is running. */
  let checking = false;

  async function read(fresh = false): Promise<DownList> {
    if (!store) return list;
    if (!fresh && now() - readAt < FRESH_MS) return list;
    try {
      const got = await store.get(KEY);
      let kept: DownList = {};
      if (got && typeof got === 'object') kept = got as DownList;
      list = withoutGone(kept);
      readAt = now();
      // Kept from before their source was taken away: they leave the store too.
      if (Object.keys(list).length < Object.keys(kept).length) await write(list);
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
    if (isGone(place)) return;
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

  /** One check: every copy due, one after another. */
  async function tryDue(attempt: Attempt, listed: Listed) {
    const current = await read(true);
    for (const [place, d] of Object.entries(current)) {
      if (now() - d.tried < RETRY_MS) continue;
      trying.add(place);
      let left: Pick<DownPlace, 'chapter' | 'n'> | null;
      try {
        left = await stillDown(place, d, attempt, listed);
      } catch (e) {
        // Suwayomi is away, so nothing was learnt of any site: all of them wait for the next check.
        if (e instanceof EngineAway) return;
        throw e;
      } finally {
        trying.delete(place);
      }
      if (!left) {
        await clear(place);
        continue;
      }
      const latest = await read(true);
      if (!latest[place]) continue;
      await write({ ...latest, [place]: { ...latest[place], ...left, tried: now() } });
    }
  }

  /**
   * The page to try a copy by next time, or null when one came: the page that failed is tried, then
   * the first of another chapter listed now, as its site may have lost that one alone.
   */
  async function stillDown(place: string, d: DownPlace, attempt: Attempt, listed: Listed): Promise<Pick<DownPlace, 'chapter' | 'n'> | null> {
    if (await comes(() => attempt(d.chapter, d.n))) return null;
    let chapters: string[] = [];
    await comes(async () => { chapters = await listed(place); });
    const other = chapters.find((id) => id !== d.chapter);
    if (!other) return { chapter: d.chapter, n: d.n };
    if (await comes(() => attempt(other, 0))) return null;
    return { chapter: other, n: 0 };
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

    async check(attempt, listed) {
      if (checking) return;
      checking = true;
      try {
        await tryDue(attempt, listed);
      } finally {
        checking = false;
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
