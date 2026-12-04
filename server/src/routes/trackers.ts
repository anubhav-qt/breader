import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  TrackerChecked,
  TrackerConnect,
  TrackerName,
  TrackerSeriesSave,
  TRACKERS,
  trackerReturnPath,
  type Tracker,
  type TrackerLinkView,
  type TrackersAnswer,
  type TrackerUnsure,
} from '@breader/shared';
import type { AppEnv, Deps } from '../context.ts';
import { libraryItems, trackerLinks, trackerSeries } from '../db/schema.ts';
import { ApiError, parse, readJson } from '../lib/errors.ts';
import { rateLimit } from '../lib/http.ts';
import { requireLibrary } from '../lib/library.ts';
import { log } from '../log.ts';
import { keepLink } from '../trackers/links.ts';
import { checkSeries, saveSeries } from '../trackers/series.ts';
import { SiteAway, TokenGone, type Site, type Tokens } from '../trackers/sites.ts';

/*
 * AniList and MyAnimeList connected to the reader's library (Settings, AniList and MAL): the login's
 * code swapped for tokens kept here, never in the app; Disconnect; Sync now; and which series an
 * import found, so the sync (trackers/run.ts) knows them and the unsure ones wait for the reader.
 */

const cantConnect = () => new ApiError(400, 'tracker_login', 'That login didn’t work. Try Connect again.');
const away = () => new ApiError(503, 'tracker_away', 'The site isn’t answering just now. Try again in a minute.');
const notHere = () => new ApiError(404, 'tracker_off', 'This server can’t connect to that site.');

/** Whether an address is the app's own page for a site's login to come back to. */
export function returnsHome(redirect: string, tracker: Tracker, origins: string[]): boolean {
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

export function trackerRoutes(deps: Deps) {
  const { db, env } = deps;
  const sites = deps.trackerSites ?? {};
  const r = new Hono<AppEnv>();
  const limit = rateLimit({ name: 'trackers', max: 300, windowMs: 60_000 });
  // Hono's /trackers/* takes /trackers itself too: one use, so a call counts once.
  r.use('/trackers/*', limit, requireLibrary(deps));
  // Each Connect asks the site to swap a code: fewer.
  const connects = rateLimit({ name: 'trackers-connect', max: 20, windowMs: 60_000 });

  const siteOf = (name: string): Site => {
    const tracker = parse(TrackerName, name);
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
    const links: TrackerLinkView[] = rows.map((row) => ({ tracker: row.tracker as Tracker, user: row.user, broken: row.brokenAt !== null }));
    const clients = {} as TrackersAnswer['clients'];
    for (const tracker of TRACKERS) clients[tracker] = sites[tracker]?.clientId ?? null;
    const asked = rows.some((row) => row.askedAt !== null && row.brokenAt === null);
    return c.json<TrackersAnswer>({ links, clients, asked });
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
      if (err instanceof SiteAway) throw away();
      log.warn({ err, tracker: site.tracker }, 'connecting a list failed');
      throw away();
    }
    await keepLink(deps.pool, env.KEY_PEPPER, c.var.library.id, site.tracker, user, tokens);
    return c.json<TrackerLinkView>({ tracker: site.tracker, user, broken: false });
  });

  r.delete('/trackers/:tracker', async (c) => {
    const tracker = parse(TrackerName, c.req.param('tracker'));
    await db.delete(trackerLinks).where(and(eq(trackerLinks.libraryId, c.var.library.id), eq(trackerLinks.tracker, tracker)));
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
