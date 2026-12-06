import type pg from 'pg';
import { LIST_STATUSES, trackerPrefsOf, type ListStatus, type SyncTracker, type TrackerPrefs } from '@breader/shared';
import { ApiError } from '../lib/errors.ts';
import { log } from '../log.ts';
import { idsOf, type IdHands } from './ids.ts';
import { accessFor, breakLink, renewLink, type Link } from './links.ts';
import { chaptersRead, statusOf, writeFor, type Sent } from './plan.ts';
import { NoSuchSeries, SeriesRefused, SiteAway, TokenGone, type MangaBakaSite, type Sites } from './sites.ts';

/*
 * Keeps each connected list where its reader is (Settings, Connect Trackers): run every minute. A
 * library with Sync and Auto Sync on has every manga series it read further sent; one with Sync
 * now asked has every series looked at once. A series' ids are found once (ids.ts), a few a run,
 * and its MangaBaka id by them; one an import found by name alone waits for the reader's check. A site that's busy is left for
 * the next run; one that no longer takes the login is marked, and nothing goes to it until the
 * reader connects again.
 */

export interface TrackerRun {
  pool: pg.Pool;
  pepper: string;
  sites: Sites;
  /** Finding ids on MangaDex and AniList; null where there's no manga. */
  ids: IdHands | null;
  now?: () => number;
}

export interface RunResult {
  libraries: number;
  sent: number;
  found: number;
  /** Series a site couldn't take just now, or ids not found yet: the next run goes on. */
  more: boolean;
}

/** Series whose ids are looked for in a run at most: each is a call or two to MangaDex and AniList. */
const FIND_PER_RUN = 10;
/** A series no site named ids for is looked at again this long after. */
const FIND_AGAIN_MS = 7 * 86_400_000;
const DAY_MS = 86_400_000;
/** A long MyAnimeList login (a month) is renewed once it has this little left, before its refresh token runs out with it. */
const RENEW_BEFORE_MS = 11 * DAY_MS;
/** A short one (an hour) is renewed this long after it ran out, so its month-long refresh token never does. */
const RENEW_AFTER_MS = 20 * DAY_MS;
/** The lock that keeps two servers from running at once. */
const LOCK = 0x7472_6b72;

interface SeriesRow {
  book_id: string;
  url: string;
  title: string;
  edit_status: string | null;
  adult: boolean | null;
  mark: unknown;
  anilist_id: number | null;
  mal_id: number | null;
  mangabaka_id: number | null;
  mangabaka_at: Date | null;
  sure: boolean | null;
  found_at: Date | null;
  sent: Record<string, Sent> | null;
}

interface LinkRow {
  library_id: string;
  tracker: SyncTracker;
  access_sealed: string;
  refresh_sealed: string | null;
  expires_at: Date | null;
  asked_at: Date | null;
  prefs: Record<string, unknown> | null;
}

/** A library to sync: its switches, its connected sites, and whether Sync now was asked. */
interface Due {
  libraryId: string;
  prefs: TrackerPrefs;
  links: Link[];
  asked: boolean;
}

const statusOrNull = (s: string | null): ListStatus | null => {
  if (s !== null && (LIST_STATUSES as readonly string[]).includes(s)) return s as ListStatus;
  return null;
};

function linkOf(r: LinkRow): Link {
  return {
    libraryId: r.library_id,
    tracker: r.tracker,
    accessSealed: r.access_sealed,
    refreshSealed: r.refresh_sealed,
    expiresAt: r.expires_at,
    askedAt: r.asked_at,
  };
}

/** Every working link, by library, with its library's switches. */
async function linksByLibrary(pool: pg.Pool): Promise<Map<string, { prefs: TrackerPrefs; links: Link[] }>> {
  const { rows } = await pool.query<LinkRow>(
    `SELECT l.library_id, l.tracker, l.access_sealed, l.refresh_sealed, l.expires_at, l.asked_at, s.prefs
       FROM tracker_links l
       JOIN libraries b ON b.id = l.library_id
       LEFT JOIN library_settings s ON s.library_id = l.library_id
      WHERE l.broken_at IS NULL AND b.retired_at IS NULL
      ORDER BY l.library_id, l.tracker`,
  );
  const out = new Map<string, { prefs: TrackerPrefs; links: Link[] }>();
  for (const r of rows) {
    let lib = out.get(r.library_id);
    if (!lib) {
      lib = { prefs: trackerPrefsOf(r.prefs), links: [] };
      out.set(r.library_id, lib);
    }
    lib.links.push(linkOf(r));
  }
  return out;
}

/** The libraries to sync this run. */
function dueOf(all: Map<string, { prefs: TrackerPrefs; links: Link[] }>): Due[] {
  const due: Due[] = [];
  for (const [libraryId, lib] of all) {
    if (!lib.prefs.sync) continue;
    const asked = lib.links.some((l) => l.askedAt !== null);
    if (!lib.prefs.auto && !asked) continue;
    due.push({ libraryId, prefs: lib.prefs, links: lib.links, asked });
  }
  return due;
}

async function seriesOf(pool: pg.Pool, libraryId: string): Promise<SeriesRow[]> {
  const { rows } = await pool.query<SeriesRow>(
    `SELECT i.book_id, i.url, i.title, i.edit_status, COALESCE(i.edit_adult, i.adult) AS adult, r.mark,
            t.anilist_id, t.mal_id, t.mangabaka_id, t.mangabaka_at, t.sure, t.found_at, t.sent
       FROM library_items i
       LEFT JOIN reading_states r ON r.library_id = i.library_id AND r.book_id = i.book_id
       LEFT JOIN tracker_series t ON t.library_id = i.library_id AND t.book_id = i.book_id
      WHERE i.library_id = $1 AND i.removed_at IS NULL AND NOT i.shared_only
        AND i.source = 'remote' AND i.format = 'CBZ' AND i.url IS NOT NULL
        AND i.edit_track IS NOT FALSE
      ORDER BY r.read_at DESC NULLS LAST, i.book_id`,
    [libraryId],
  );
  return rows;
}

/** Whether a series' ids are looked for this run: none kept yet, or none found a while ago. */
function wantsIds(s: SeriesRow, now: number): boolean {
  if (s.sure === null) return true;
  if (s.anilist_id !== null || s.mal_id !== null) return false;
  if (s.found_at === null) return false;
  return now - s.found_at.getTime() > FIND_AGAIN_MS;
}

/** The AniList id of an import's series whose MyAnimeList id is still to look up; null for any other. */
function malToFind(s: SeriesRow): number | null {
  if (s.sure !== true || s.mal_id !== null || s.found_at !== null) return null;
  return s.anilist_id;
}

/** Whether a lookup failed for good: the series is gone from the site that was asked. */
function gone(err: unknown): boolean {
  if (err instanceof NoSuchSeries) return true;
  return err instanceof ApiError && err.status === 404;
}

async function keepIds(pool: pg.Pool, libraryId: string, s: SeriesRow, anilist: number | null, mal: number | null, now: number): Promise<void> {
  await pool.query(
    `INSERT INTO tracker_series (library_id, book_id, anilist_id, mal_id, sure, found_at)
     VALUES ($1, $2, $3, $4, true, now())
     ON CONFLICT (library_id, book_id) DO UPDATE SET anilist_id = EXCLUDED.anilist_id, mal_id = EXCLUDED.mal_id, sure = true, found_at = now()`,
    [libraryId, s.book_id, anilist, mal],
  );
  s.anilist_id = anilist;
  s.mal_id = mal;
  s.sure = true;
  s.found_at = new Date(now);
}

/** Whether a series' MangaBaka id is looked for this run: it has ids to look by, and wasn't looked for lately. */
function bakaToFind(s: SeriesRow, now: number): boolean {
  if (s.sure !== true || s.mangabaka_id !== null) return false;
  if (s.anilist_id === null && s.mal_id === null) return false;
  if (s.mangabaka_at === null) return true;
  return now - s.mangabaka_at.getTime() > FIND_AGAIN_MS;
}

async function keepBaka(pool: pg.Pool, libraryId: string, s: SeriesRow, id: number | null, now: number): Promise<void> {
  await pool.query('UPDATE tracker_series SET mangabaka_id = $3, mangabaka_at = now() WHERE library_id = $1 AND book_id = $2', [libraryId, s.book_id, id]);
  s.mangabaka_id = id;
  s.mangabaka_at = new Date(now);
}

/** The series' id on a site's list; null when it has none there yet. */
function idOn(s: SeriesRow, tracker: SyncTracker): number | null {
  if (tracker === 'mal') return s.mal_id;
  if (tracker === 'mangabaka') return s.mangabaka_id;
  return s.anilist_id;
}

async function keepSent(pool: pg.Pool, libraryId: string, bookId: string, tracker: SyncTracker, sent: Sent): Promise<void> {
  await pool.query(
    `UPDATE tracker_series SET sent = sent || jsonb_build_object($3::text, $4::jsonb)
      WHERE library_id = $1 AND book_id = $2`,
    [libraryId, bookId, tracker, JSON.stringify(sent)],
  );
}

/** Whether a MyAnimeList login is renewed now, used or not. */
export function renewDue(expiresAt: Date, now: number): boolean {
  const left = expiresAt.getTime() - now;
  // A month-long one in its last days. Under a day left, it's an hour-long one: renewed as it's used.
  if (left > DAY_MS && left < RENEW_BEFORE_MS) return true;
  return -left >= RENEW_AFTER_MS;
}

/** MyAnimeList logins near their end get a new month, whatever their switches. */
async function keepAlive(r: TrackerRun, all: Map<string, { links: Link[] }>, now: number): Promise<void> {
  const site = r.sites.mal;
  if (!site) return;
  for (const lib of all.values()) {
    for (const link of lib.links) {
      if (link.tracker !== 'mal' || link.expiresAt === null) continue;
      if (!renewDue(link.expiresAt, now)) continue;
      try {
        await renewLink(r.pool, r.pepper, link, site);
      } catch (err) {
        if (err instanceof TokenGone) await breakLink(r.pool, link);
        else log.warn({ err }, 'renewing a MyAnimeList login failed');
      }
    }
  }
}

/** One library's series sent to its lists. */
async function syncLibrary(r: TrackerRun, due: Due, budget: { find: number }, result: RunResult, now: number): Promise<void> {
  const series = await seriesOf(r.pool, due.libraryId);
  // A site that's away or refused the login is left alone for the rest of the run.
  const stopped = new Set<SyncTracker>();
  // Sites with a series left for the next run: Sync now isn't done for them yet.
  const unfinished = new Set<SyncTracker>();
  const leaveAll = () => {
    for (const link of due.links) unfinished.add(link.tracker);
  };
  const withMal = due.links.some((l) => l.tracker === 'mal');
  let baka: MangaBakaSite | null = null;
  if (due.links.some((l) => l.tracker === 'mangabaka')) baka = r.sites.mangabaka ?? null;
  for (const s of series) {
    // 18+ goes only with Sync 18+, and one not known yet waits until it is.
    if (s.adult !== false && !due.prefs.adult) continue;
    if (wantsIds(s, now)) {
      // With no manga on this server, its ids can't be found here at all.
      if (r.ids === null) continue;
      if (budget.find <= 0) {
        result.more = true;
        leaveAll();
        continue;
      }
      budget.find -= 1;
      try {
        const found = await idsOf(s.url, s.title, r.ids);
        await keepIds(r.pool, due.libraryId, s, found.anilist, found.mal, now);
        result.found += 1;
      } catch (err) {
        if (gone(err)) {
          // Gone from the sites: looked for again in a week.
          await keepIds(r.pool, due.libraryId, s, null, null, now);
        } else {
          log.warn({ err, book: s.book_id }, 'finding a series on the lists failed');
          result.more = true;
          leaveAll();
        }
        continue;
      }
    }
    const anilistId = malToFind(s);
    if (anilistId !== null && withMal && r.ids !== null) {
      if (budget.find <= 0) {
        result.more = true;
        unfinished.add('mal');
      } else {
        budget.find -= 1;
        try {
          const mal = await r.ids.malIdOf(anilistId);
          await keepIds(r.pool, due.libraryId, s, anilistId, mal, now);
        } catch (err) {
          if (gone(err)) {
            await keepIds(r.pool, due.libraryId, s, anilistId, null, now);
          } else {
            log.warn({ err, book: s.book_id }, 'finding a series on MyAnimeList failed');
            result.more = true;
            unfinished.add('mal');
          }
        }
      }
    }
    if (baka !== null && bakaToFind(s, now)) {
      await findBaka(r, due, baka, s, budget, result, stopped, unfinished, now);
    }
    if (s.sure !== true) continue;
    const marked = chaptersRead(s.mark);
    const edit = statusOrNull(s.edit_status);
    for (const link of due.links) {
      if (stopped.has(link.tracker)) continue;
      const site = r.sites[link.tracker];
      if (!site) continue;
      const id = idOn(s, link.tracker);
      if (id === null) continue;
      const last = s.sent?.[link.tracker] ?? null;
      // A mark that reads less than was sent (an extra with no number, a chapter read again) never takes the list back.
      let read = marked;
      if (last !== null && last.read > read) read = last.read;
      const status = statusOf(edit, read, last);
      const same = last !== null && last.read === read && last.status === status;
      if (same && !due.asked) continue;
      try {
        const access = await accessFor(r.pool, r.pepper, link, site, now);
        const spot = await site.spot(access, id);
        const write = writeFor(read, status, spot, due.prefs.all);
        if (write !== null) {
          await site.save(access, id, write.progress, write.status, write.rereading);
          result.sent += 1;
        }
        await keepSent(r.pool, due.libraryId, s.book_id, link.tracker, { read, status });
      } catch (err) {
        if (err instanceof TokenGone) {
          await breakLink(r.pool, link);
          stopped.add(link.tracker);
        } else if (err instanceof SiteAway) {
          stopped.add(link.tracker);
          result.more = true;
        } else if (err instanceof NoSuchSeries || err instanceof SeriesRefused) {
          // A wrong id, or one the site won't let this login have: it's not asked about again until the reader reads on.
          await keepSent(r.pool, due.libraryId, s.book_id, link.tracker, { read, status });
        } else {
          log.warn({ err, book: s.book_id, tracker: link.tracker }, 'sending a series to a list failed');
          result.more = true;
          unfinished.add(link.tracker);
        }
      }
    }
  }
  // Sync now is done for each site that took every series.
  for (const link of due.links) {
    if (link.askedAt === null || stopped.has(link.tracker) || unfinished.has(link.tracker)) continue;
    // A date here holds milliseconds, Postgres's microseconds too.
    await r.pool.query(
      `UPDATE tracker_links SET asked_at = NULL
        WHERE library_id = $1 AND tracker = $2 AND date_trunc('milliseconds', asked_at) <= $3`,
      [link.libraryId, link.tracker, link.askedAt],
    );
  }
}

/** Looks up a series' MangaBaka id by its AniList or MyAnimeList id, from the run's budget. */
async function findBaka(
  r: TrackerRun,
  due: Due,
  baka: MangaBakaSite,
  s: SeriesRow,
  budget: { find: number },
  result: RunResult,
  stopped: Set<SyncTracker>,
  unfinished: Set<SyncTracker>,
  now: number,
): Promise<void> {
  if (stopped.has('mangabaka')) return;
  if (budget.find <= 0) {
    result.more = true;
    unfinished.add('mangabaka');
    return;
  }
  budget.find -= 1;
  try {
    const id = await baka.idOf(s.anilist_id, s.mal_id);
    // None found: looked for again in a week.
    await keepBaka(r.pool, due.libraryId, s, id, now);
  } catch (err) {
    if (err instanceof SiteAway) {
      stopped.add('mangabaka');
    } else {
      log.warn({ err, book: s.book_id }, 'finding a series on MangaBaka failed');
      unfinished.add('mangabaka');
    }
    result.more = true;
  }
}

/** One run over every library with a list connected. Null when another server is running one. */
export async function runTrackers(r: TrackerRun, signal: AbortSignal): Promise<RunResult | null> {
  const client = await r.pool.connect();
  try {
    const { rows } = await client.query<{ got: boolean }>('SELECT pg_try_advisory_lock($1) AS got', [LOCK]);
    if (!rows[0].got) return null;
    try {
      const now = (r.now ?? Date.now)();
      const result: RunResult = { libraries: 0, sent: 0, found: 0, more: false };
      const all = await linksByLibrary(r.pool);
      await keepAlive(r, all, now);
      const budget = { find: FIND_PER_RUN };
      for (const due of dueOf(all)) {
        if (signal.aborted) break;
        result.libraries += 1;
        await syncLibrary(r, due, budget, result, now);
      }
      return result;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK]);
    }
  } finally {
    client.release();
  }
}
