import type pg from 'pg';
import { chaptersRead, LIST_STATUSES, trackerPrefsOf, type ListStatus, type SyncTracker, type TrackerPrefs } from '@breader/shared';
import { ApiError } from '../lib/errors.ts';
import { log } from '../log.ts';
import { idsOf, type FoundIds, type IdHands } from './ids.ts';
import { accessFor, breakLink, renewLink, type Link } from './links.ts';
import { heardOn, statusOf, writeFor, type Sent } from './plan.ts';
import type { Rests } from './rests.ts';
import { NoSuchSeries, SeriesRefused, SiteAway, SiteBusy, TokenGone, type Sites } from './sites.ts';

/*
 * Keeps each connected list where its reader is (Settings, Connect Trackers): run every minute. A
 * library with Sync and Auto Sync on has every manga series it read further sent; one with Sync
 * now asked has every series looked at once. A series' ids are found once (ids.ts), a few a run,
 * and its MangaBaka id by them; one that can't be looked up rests before it's tried again (rests.ts),
 * and one an import found by name alone waits for the reader's check. A site that's busy is left for
 * the next run, which goes on where this one stopped; one that no longer takes the login is marked,
 * and nothing goes to it until the reader connects again.
 */

export interface TrackerRun {
  pool: pg.Pool;
  pepper: string;
  sites: Sites;
  /** Finding ids on MangaDex and AniList; null where there's no manga. */
  ids: IdHands | null;
  /** Lookups that failed, kept from run to run. */
  rests: Rests;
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

/** A library to sync: its switches, and its connected sites. */
interface Due {
  libraryId: string;
  prefs: TrackerPrefs;
  links: Link[];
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

/** The libraries to sync this run: with Auto Sync off, only the sites Sync now isn't done for yet. */
function dueOf(all: Map<string, { prefs: TrackerPrefs; links: Link[] }>): Due[] {
  const due: Due[] = [];
  for (const [libraryId, lib] of all) {
    if (!lib.prefs.sync) continue;
    let links = lib.links;
    if (!lib.prefs.auto) links = links.filter((l) => l.askedAt !== null);
    if (links.length === 0) continue;
    due.push({ libraryId, prefs: lib.prefs, links });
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

/** One library's part of a run. */
interface Turn {
  r: TrackerRun;
  due: Due;
  now: number;
  /** Lookups left for the whole run. */
  budget: { find: number };
  result: RunResult;
  /** Sites that are away or refused the login: left alone for the rest of the run. */
  stopped: Set<SyncTracker>;
  /** Sites with a series left for the next run: Sync now isn't done for them yet. */
  unfinished: Set<SyncTracker>;
}

/** What the run asks about one series: its ids for these sites, or its place on one's list. */
interface Ask {
  s: SeriesRow;
  /** Its name in Rests. */
  key: string;
  trackers: SyncTracker[];
}

function askOf(t: Turn, s: SeriesRow, what: 'ids' | 'list', trackers: SyncTracker[]): Ask {
  return { s, key: [t.due.libraryId, s.book_id, what, ...trackers].join(' '), trackers };
}

/** When Sync now was last asked for one of these sites, in milliseconds; null when it's done for them all. */
function askedFor(t: Turn, trackers: SyncTracker[]): number | null {
  let last: number | null = null;
  for (const link of t.due.links) {
    if (link.askedAt === null || !trackers.includes(link.tracker)) continue;
    last = Math.max(last ?? 0, link.askedAt.getTime());
  }
  return last;
}

/** Leaves an ask for a later run. Sync now waits for it, unless it has failed a few times in a row. */
function leave(t: Turn, ask: Ask): void {
  if (t.r.rests.givenUp(ask.key, askedFor(t, ask.trackers))) return;
  t.result.more = true;
  for (const tracker of ask.trackers) t.unfinished.add(tracker);
}

/** Whether a site was only too busy to be asked, which says nothing of the series. */
function onlyBusy(err: unknown): boolean {
  if (err instanceof SiteBusy) return true;
  return err instanceof ApiError && err.code.endsWith('_busy');
}

/** An ask that failed: it rests, so it isn't first again at the next run. */
function failed(t: Turn, ask: Ask, err: unknown): void {
  log.warn({ err, book: ask.s.book_id, trackers: ask.trackers }, 'asking a list site about a series failed');
  t.result.more = true;
  if (!onlyBusy(err)) t.r.rests.failed(ask.key, t.now);
  leave(t, ask);
}

/** One of the run's lookups of a series' ids. `look` keeps what it finds, none too, and throws when it couldn't ask. */
async function lookUp(t: Turn, ask: Ask, look: () => Promise<void>): Promise<void> {
  const resting = t.r.rests.resting(ask.key, t.now, askedFor(t, ask.trackers));
  if (resting || t.budget.find <= 0) {
    leave(t, ask);
    return;
  }
  t.budget.find -= 1;
  try {
    await look();
    t.r.rests.answered(ask.key);
  } catch (err) {
    failed(t, ask, err);
  }
}

/** Finds the ids of a series no import named, on AniList and MyAnimeList. */
async function findIds(t: Turn, s: SeriesRow): Promise<void> {
  // With no manga on this server, its ids can't be found here at all.
  const ids = t.r.ids;
  if (ids === null || !wantsIds(s, t.now)) return;
  const ask = askOf(t, s, 'ids', t.due.links.map((l) => l.tracker));
  await lookUp(t, ask, async () => {
    let found: FoundIds = { anilist: null, mal: null };
    try {
      found = await idsOf(s.url, s.title, ids);
      t.result.found += 1;
    } catch (err) {
      // Gone from the sites: looked for again in a week.
      if (!gone(err)) throw err;
    }
    await keepIds(t.r.pool, t.due.libraryId, s, found.anilist, found.mal, t.now);
  });
}

/** Finds the MyAnimeList id of a series an import named by AniList's alone. */
async function findMal(t: Turn, s: SeriesRow): Promise<void> {
  const ids = t.r.ids;
  const anilistId = malToFind(s);
  if (ids === null || anilistId === null) return;
  if (!t.due.links.some((l) => l.tracker === 'mal')) return;
  await lookUp(t, askOf(t, s, 'ids', ['mal']), async () => {
    let mal: number | null = null;
    try {
      mal = await ids.malIdOf(anilistId);
    } catch (err) {
      if (!gone(err)) throw err;
    }
    await keepIds(t.r.pool, t.due.libraryId, s, anilistId, mal, t.now);
  });
}

/** Finds a series' MangaBaka id by its AniList or MyAnimeList id. */
async function findBaka(t: Turn, s: SeriesRow): Promise<void> {
  const baka = t.r.sites.mangabaka;
  if (!baka || t.stopped.has('mangabaka') || !bakaToFind(s, t.now)) return;
  if (!t.due.links.some((l) => l.tracker === 'mangabaka')) return;
  await lookUp(t, askOf(t, s, 'ids', ['mangabaka']), async () => {
    try {
      const id = await baka.idOf(s.anilist_id, s.mal_id);
      // None found: looked for again in a week.
      await keepBaka(t.r.pool, t.due.libraryId, s, id, t.now);
    } catch (err) {
      if (err instanceof SiteAway) t.stopped.add('mangabaka');
      throw err;
    }
  });
}

/** Sends a series to one list, when it's read further than was last sent or Sync now asks for it. */
async function sendTo(t: Turn, s: SeriesRow, link: Link): Promise<void> {
  const site = t.r.sites[link.tracker];
  const id = idOn(s, link.tracker);
  if (!site || id === null || t.stopped.has(link.tracker)) return;
  const edit = statusOrNull(s.edit_status);
  const last = s.sent?.[link.tracker] ?? null;
  // A mark that reads less than was sent (an extra with no number, a chapter read again) never takes the list back.
  let read = chaptersRead(s.mark);
  if (last !== null && last.read > read) read = last.read;
  let status = statusOf(edit, read, last);
  const same = last !== null && last.read === read && last.status === status;
  // Looked at already for this Sync now, by a run that couldn't finish: this one goes on with the rest.
  const asked = askedFor(t, [link.tracker]);
  const looked = asked === null || last?.asked === asked;
  if (same && looked) return;
  const ask = askOf(t, s, 'list', [link.tracker]);
  if (t.r.rests.resting(ask.key, t.now, asked)) {
    leave(t, ask);
    return;
  }
  const keep = () => keepSent(t.r.pool, t.due.libraryId, s.book_id, link.tracker, { read, status, asked: asked ?? undefined });
  try {
    const access = await accessFor(t.r.pool, t.r.pepper, link, site, t.now);
    const spot = await site.spot(access, id);
    // Nothing sent to this login yet: the list itself says how far it had got.
    if (last === null) status = statusOf(edit, read, heardOn(spot));
    const write = writeFor(read, status, spot, t.due.prefs.all);
    if (write !== null) {
      await site.save(access, id, write.progress, write.status, write.rereading);
      t.result.sent += 1;
    }
    await keep();
    t.r.rests.answered(ask.key);
  } catch (err) {
    if (err instanceof TokenGone) {
      await breakLink(t.r.pool, link);
      t.stopped.add(link.tracker);
    } else if (err instanceof NoSuchSeries || err instanceof SeriesRefused) {
      // A wrong id, or one the site won't let this login have: it's not asked about again until the reader reads on.
      await keep();
    } else {
      failed(t, ask, err);
      if (err instanceof SiteAway) t.stopped.add(link.tracker);
    }
  }
}

/** Sync now is done for each site that took every series. */
async function endSyncNow(t: Turn): Promise<void> {
  for (const link of t.due.links) {
    if (link.askedAt === null || t.stopped.has(link.tracker) || t.unfinished.has(link.tracker)) continue;
    // A date here holds milliseconds, Postgres's microseconds too.
    await t.r.pool.query(
      `UPDATE tracker_links SET asked_at = NULL
        WHERE library_id = $1 AND tracker = $2 AND date_trunc('milliseconds', asked_at) <= $3`,
      [link.libraryId, link.tracker, link.askedAt],
    );
  }
}

/** One library's series sent to its lists. */
async function syncLibrary(t: Turn): Promise<void> {
  for (const s of await seriesOf(t.r.pool, t.due.libraryId)) {
    // 18+ goes only with Sync 18+, and one not known yet waits until it is.
    if (s.adult !== false && !t.due.prefs.adult) continue;
    await findIds(t, s);
    await findMal(t, s);
    await findBaka(t, s);
    if (s.sure !== true) continue;
    for (const link of t.due.links) await sendTo(t, s, link);
  }
  await endSyncNow(t);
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
        await syncLibrary({ r, due, now, budget, result, stopped: new Set(), unfinished: new Set() });
      }
      return result;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK]);
    }
  } finally {
    client.release();
  }
}
