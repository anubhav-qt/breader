import { and, asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  BakaListQuery,
  SYNC_TRACKERS,
  SyncTrackerName,
  TrackerAsk,
  isOfferedTracker,
  trackerAskKey,
  TrackerChecked,
  TrackerConnect,
  TrackerSeriesSave,
  trackerReturnPath,
  type SyncTracker,
  type TrackerLinkView,
  type TrackersAnswer,
  type TrackerList,
  type TrackerUnsure,
} from '@breader/shared';
import type { AppEnv, Deps } from '../context.ts';
import { libraryItems, trackerAsks, trackerLinks, trackerSeries } from '../db/schema.ts';
import { ApiError, parse, readJson } from '../lib/errors.ts';
import { rateLimit } from '../lib/http.ts';
import { requireLibrary } from '../lib/library.ts';
import { log } from '../log.ts';
import { bakaEntries } from '../trackers/bakaList.ts';
import { accessFor, breakLink, dropLink, keepLink, workingLink } from '../trackers/links.ts';
import { checkSeries, saveSeries } from '../trackers/series.ts';
import { SiteAway, TokenGone, type BakaListed, type BakaPage, type MangaBakaSite, type Site, type Tokens } from '../trackers/sites.ts';

/*
 * AniList, MyAnimeList and MangaBaka connected to the reader's library (Settings, Connect Trackers):
 * the login's code swapped for tokens kept here, never in the app; Disconnect; Sync now; which
 * series an import found, so the sync (trackers/run.ts) knows them and the unsure ones wait for the
 * reader; and asking the owner for another tracker by name.
 */

const cantConnect = () => new ApiError(400, 'tracker_login', 'That login didn’t work. Try Connect again.');
const away = () => new ApiError(503, 'tracker_away', 'The site isn’t answering just now. Try again in a minute.');
const notHere = () => new ApiError(404, 'tracker_off', 'This server can’t connect to that site.');
const notLinked = () => new ApiError(409, 'tracker_unlinked', 'Link MangaBaka first.');
const offered = () => new ApiError(409, 'tracker_offered', 'That one is here already.');

/** Whether an address is the app's own page for a site's login to come back to. */
export function returnsHome(redirect: string, tracker: SyncTracker, origins: string[]): boolean {
  let url: URL;
  try {
    url = new URL(redirect);
  } catch {
    return false;
  }
  if (url.search !== '' || url.hash !== '') return false;
  // A name or password before the host hides where the address really goes.
  if (url.username !== '' || url.password !== '') return false;
  if (url.pathname !== trackerReturnPath(tracker)) return false;
  return origins.includes(url.origin);
}

/** An older app's whole MangaBaka list, page after page, until it ends or the app stops waiting. */
async function wholeList(site: MangaBakaSite, access: string, signal: AbortSignal): Promise<BakaPage> {
  const listed: BakaListed[] = [];
  let next: number | null = 1;
  while (next !== null) {
    if (signal.aborted) throw new SiteAway('mangabaka', 'the app stopped waiting');
    const got = await site.listPage(access, next);
    listed.push(...got.listed);
    next = got.next;
  }
  return { listed, next: null };
}

export function trackerRoutes(deps: Deps) {
  const { db, env } = deps;
  const sites = deps.trackerSites ?? {};
  const r = new Hono<AppEnv>();
  const limit = rateLimit({ name: 'trackers', max: 300, windowMs: 60_000 });
  // Hono's /trackers/* takes /trackers itself too: one use, so a call counts once.
  r.use('/trackers/*', limit, requireLibrary(deps));
  // Each Connect asks the site to swap a code: fewer.
  const connects = rateLimit({ name: 'trackers-connect', max: 20, windowMs: 60_000 });
  // Asks reach the owner: fewer, as for sources.
  const asks = rateLimit({ name: 'trackers-ask', max: 10, windowMs: 60_000 });

  const siteOf = (name: string): Site => {
    const tracker = parse(SyncTrackerName, name);
    const site = sites[tracker];
    if (!site) throw notHere();
    return site;
  };

  r.get('/trackers', async (c) => {
    const lib = c.var.library;
    const rows = await db
      .select({ tracker: trackerLinks.tracker, user: trackerLinks.userName, brokenAt: trackerLinks.brokenAt, askedAt: trackerLinks.askedAt })
      .from(trackerLinks)
      .where(eq(trackerLinks.libraryId, lib.id));
    const links: TrackerLinkView[] = rows.map((row) => ({ tracker: row.tracker as SyncTracker, user: row.user, broken: row.brokenAt !== null }));
    const clients = {} as TrackersAnswer['clients'];
    for (const tracker of SYNC_TRACKERS) clients[tracker] = sites[tracker]?.clientId ?? null;
    const asked = rows.some((row) => row.askedAt !== null && row.brokenAt === null);
    const requested = await db.select({ name: trackerAsks.name }).from(trackerAsks).where(eq(trackerAsks.libraryId, lib.id)).orderBy(asc(trackerAsks.at));
    return c.json<TrackersAnswer>({ links, clients, asked, requested: requested.map((row) => row.name) });
  });

  r.post('/trackers/:tracker/connect', connects, async (c) => {
    const site = siteOf(c.req.param('tracker'));
    const body = parse(TrackerConnect, await readJson(c));
    if (!returnsHome(body.redirect, site.tracker, env.ALLOWED_ORIGINS)) throw cantConnect();
    let user: string;
    let tokens: Tokens;
    try {
      tokens = await site.exchange(body.code, body.redirect, body.verifier);
      user = await site.viewer(tokens.access);
    } catch (err) {
      if (err instanceof TokenGone) throw cantConnect();
      log.warn({ err, tracker: site.tracker }, 'connecting a list failed');
      throw away();
    }
    await keepLink(deps.pool, env.KEY_PEPPER, c.var.library.id, site.tracker, user, tokens);
    return c.json<TrackerLinkView>({ tracker: site.tracker, user, broken: false });
  });

  r.delete('/trackers/:tracker', async (c) => {
    const tracker = parse(SyncTrackerName, c.req.param('tracker'));
    const refresh = await dropLink(deps.pool, env.KEY_PEPPER, c.var.library.id, tracker);
    // Ended on the site behind the answer: forgotten here whatever the site says.
    const site = sites[tracker];
    if (refresh !== null && site?.revoke) {
      void site.revoke(refresh).catch((err: unknown) => log.warn({ err, tracker }, 'ending a list login failed'));
    }
    return c.json({ ok: true });
  });

  // MangaBaka has no list by user name: Import list reads the list of the MangaBaka account linked
  // here, a page at a time, and adds each page's series while it asks for the next.
  r.get('/trackers/mangabaka/list', async (c) => {
    const site = sites.mangabaka;
    if (!site) throw notHere();
    const manga = deps.manga;
    if (!manga) throw new ApiError(503, 'manga_off', 'Manga isn’t on, on this server.');
    const { page } = parse(BakaListQuery, c.req.query());
    const link = await workingLink(deps.pool, c.var.library.id, 'mangabaka');
    if (link === null) throw notLinked();
    let got: BakaPage;
    try {
      const access = await accessFor(deps.pool, env.KEY_PEPPER, link, site, Date.now());
      if (page === undefined) got = await wholeList(site, access, c.req.raw.signal);
      else got = await site.listPage(access, page);
    } catch (err) {
      if (err instanceof TokenGone) {
        await breakLink(deps.pool, link);
        throw notLinked();
      }
      if (err instanceof SiteAway) throw away();
      throw err;
    }
    c.header('Cache-Control', 'private, no-store');
    const entries = await bakaEntries(got.listed, manga.anilist);
    return c.json<TrackerList>({ entries, next: got.next });
  });

  // Another tracker, by any name: it shows on the admin page's Sources part. Asked again, it stays as first typed.
  r.post('/trackers/ask', asks, async (c) => {
    const { name } = parse(TrackerAsk, await readJson(c));
    const key = trackerAskKey(name);
    if (isOfferedTracker(name)) throw offered();
    await db.insert(trackerAsks).values({ libraryId: c.var.library.id, key, name }).onConflictDoNothing();
    return c.json({ ok: true });
  });

  r.post('/trackers/sync-now', async (c) => {
    await deps.pool.query('UPDATE tracker_links SET asked_at = now() WHERE library_id = $1 AND broken_at IS NULL', [c.var.library.id]);
    return c.json({ ok: true });
  });

  // Older apps send these apart from the sync; the app now sends them in its push (tracker.put, tracker.checked).
  r.post('/trackers/series', async (c) => {
    const { series } = parse(TrackerSeriesSave, await readJson(c));
    await saveSeries(db, c.var.library.id, series);
    return c.json({ ok: true });
  });

  // Not one taken out of the library (Undo brings it back) or taken out of Personal.
  r.get('/trackers/unsure', async (c) => {
    const libraryId = c.var.library.id;
    const rows = await db
      .select({ bookId: trackerSeries.bookId, listed: trackerSeries.listed, removedAt: libraryItems.removedAt, sharedOnly: libraryItems.sharedOnly })
      .from(trackerSeries)
      .leftJoin(libraryItems, and(eq(libraryItems.libraryId, trackerSeries.libraryId), eq(libraryItems.bookId, trackerSeries.bookId)))
      .where(and(eq(trackerSeries.libraryId, libraryId), eq(trackerSeries.sure, false)));
    const series: TrackerUnsure['series'] = [];
    for (const row of rows) {
      if (row.removedAt !== null || row.sharedOnly === true) continue;
      series.push({ bookId: row.bookId, listed: row.listed });
    }
    return c.json<TrackerUnsure>({ series });
  });

  r.post('/trackers/checked', async (c) => {
    const check = parse(TrackerChecked, await readJson(c));
    await db.transaction((tx) => checkSeries(tx, c.var.library.id, check, true));
    return c.json({ ok: true });
  });

  return r;
}
