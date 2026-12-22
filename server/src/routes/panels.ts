import { and, eq, sql } from 'drizzle-orm';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { MangaId, MangaPageQuery, PageVote, PanelSeatAsk, PanelsOffer, PanelVote, SourceId, type ChapterPanels, type PagePanels, type PanelRater, type PanelSeat, type PanelsOffered, type PanelsState, type PanelVotes } from '@breader/shared';
import type { AppEnv, Deps } from '../context.ts';
import { pageVotes, panelVotes } from '../db/schema.ts';
import { ApiError, parse, readJson, signedOut } from '../lib/errors.ts';
import { networkOf } from '../lib/network.ts';
import { ownerCheck } from '../lib/owner.ts';
import { readSession } from '../lib/session.ts';
import { makeKept } from '../panels/kept.ts';

/*
 * A manga page's panels, found on the laptop with the panel model (panels/), for any reader with a
 * seat at it (panels/seats.ts). A device takes its library a seat when it opens a manga from Japan
 * with server panels on, keeps it every half a minute while it reads, and leaves when it's done.
 * When they're all taken, the app says how full it is, live, and finds panels itself meanwhile.
 * The page is the one the app reads, by the same address as its picture, which the laptop has kept
 * already.
 *
 * Whatever's found is kept for every reader (panels/kept.ts): a page anyone's had is theirs with no
 * seat, a chapter's at once, from the fallback too. A device that finds a page's panels itself sends
 * them, and they're kept once another library's device, on another network, sends the same. Readers on the same page at
 * once share the one finding.
 *
 * The owner, reading in the Panels layout, gives each panel found a thumbs up or down (panel_votes),
 * to train the model on later: its corners as the model gave them, in the pixels of its picture.
 * And the page whole one too (page_votes): whether all its panels were found right.
 */

const PING_MS = 20_000;

const keep = (c: Context<AppEnv>, found: PagePanels) => {
  c.header('Cache-Control', 'private, max-age=86400');
  return c.json(found);
};

export function panelRoutes(deps: Deps) {
  const { env, auth, manga, panels } = deps;
  const kept = makeKept(deps.pool);
  const r = new Hono<AppEnv>();

  const on = () => {
    if (!panels || !manga || !panels.on) throw new ApiError(503, 'panels_off', 'The server isn’t finding panels just now.');
    return panels;
  };
  const library = (c: Context<AppEnv>) => {
    const s = readSession(c, env);
    if (!s) throw signedOut();
    return s.libraryId;
  };
  /** The owner's accounts, as for the server voice: they always have a seat, and their devices' panels are kept at once. */
  const owner = ownerCheck(env, auth);

  /** Where a page is kept (its chapter, either size of it), and how to fetch its picture. */
  const pageOf = (c: Context<AppEnv>) => {
    const raw = c.req.param('id')!;
    const n = Number(c.req.param('n'));
    if (raw.startsWith('sw:')) {
      const id = parse(SourceId, raw);
      return { chapter: id, n, picture: () => manga!.sourcePage(id, n) };
    }
    const id = parse(MangaId, raw);
    const saver = !!parse(MangaPageQuery, c.req.query()).saver;
    return { chapter: `md:${id}`, n, picture: () => manga!.page(id, n, saver) };
  };
  const chapterOf = (raw: string) => (raw.startsWith('sw:') ? parse(SourceId, raw) : `md:${parse(MangaId, raw)}`);

  r.get('/panels', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const ok = !!panels && !!manga && panels.on && !!readSession(c, env);
    const count = ok ? await panels!.seats.count() : { used: 0, seats: 0 };
    return c.json({ allowed: ok, round: ok ? panels!.round : 0, ...count } satisfies PanelsState);
  });

  // Every half a minute from each device reading with it, and once more as it opens and closes.
  r.post('/panels/seat', async (c) => {
    const p = on();
    const lib = library(c);
    const { device } = parse(PanelSeatAsk, await readJson(c));
    const seated = await p.seats.take(lib, device, await owner(c));
    return c.json({ seated, ...(await p.seats.count()) } satisfies PanelSeat);
  });

  r.post('/panels/seat/leave', async (c) => {
    const p = on();
    const lib = library(c);
    const { device } = parse(PanelSeatAsk, await readJson(c));
    await p.seats.leave(lib, device);
    return c.json({ seated: false, ...(await p.seats.count()) } satisfies PanelSeat);
  });

  // How full it is, each time that changes, for a reader waiting for a seat.
  r.get('/panels/seats', (c) => {
    const p = on();
    library(c);
    c.header('Cache-Control', 'private, no-store');
    return streamSSE(c, async (s) => {
      let sent = Promise.resolve(p.seats.count())
        .then((count) => s.writeSSE({ data: JSON.stringify(count) }))
        .catch(() => {});
      const stop = p.seats.watch((count) => {
        sent = sent.then(() => s.writeSSE({ data: JSON.stringify(count) })).catch(() => {});
      });
      // Cloudflare closes a connection that's quiet for 100 seconds.
      const ping = setInterval(() => {
        sent = sent.then(async () => { await s.write(': ping\n\n'); }).catch(() => {});
      }, PING_MS);
      await new Promise<void>((done) => s.onAbort(() => done()));
      clearInterval(ping);
      stop();
    });
  });

  // A chapter's pages kept already, as it opens: no seat, nor the laptop, needed.
  r.get('/panels/:id/kept', async (c) => {
    library(c);
    const chapter = chapterOf(c.req.param('id'));
    // It grows as readers read: asked once a chapter by the app, which keeps it while it's open.
    c.header('Cache-Control', 'private, no-store');
    return c.json({ pages: await kept.chapter(chapter, c.var.read.pool) } satisfies ChapterPanels);
  });

  // As many as the pages fetched: a chapter or a few at once, when they're kept to read offline.
  r.get('/panels/:id/:n{[0-9]{1,4}}', async (c) => {
    const lib = library(c);
    const page = pageOf(c);
    const had = await kept.get(page.chapter, page.n, c.var.read.pool);
    // Kept from an earlier round, it's found again for a reader with a seat.
    const p = panels && manga && panels.on ? panels : null;
    const hasSeat = p ? await p.seats.has(lib) : false;
    if (had && !(p && had.round < p.round && hasSeat)) return keep(c, had);
    if (!p) throw new ApiError(503, 'panels_off', 'The server isn’t finding panels just now.');
    if (!hasSeat) throw new ApiError(409, 'panels_no_seat', 'This reader hasn’t a seat at the panel model just now.');
    try {
      return keep(c, await kept.find(page.chapter, page.n, p.round, () => p.find(`${page.chapter}:${page.n}`, page.picture, lib)));
    } catch (err) {
      if ((err as { busy?: boolean }).busy) throw new ApiError(503, 'panels_busy', 'The server is finding other pages’ panels. Try again in a moment.');
      throw err;
    }
  });

  // A page's panels as the reader's device found them, kept once another library's agree.
  r.post('/panels/:id/:n{[0-9]{1,4}}', async (c) => {
    const p = on();
    const lib = library(c);
    const page = pageOf(c);
    const offer = parse(PanelsOffer, await readJson(c));
    if (offer.round !== p.round) throw new ApiError(409, 'panels_round', `The server keeps round ${p.round} of the panel model's panels.`);
    const from = { libraryId: lib, owner: await owner(c), network: networkOf(c.var.ip, env.KEY_PEPPER) };
    const done = await kept.offer(page.chapter, page.n, from, offer);
    return c.json({ kept: done } satisfies PanelsOffered);
  });

  /** Only the owner's accounts vote on panels. */
  const rater = async (c: Context<AppEnv>) => {
    c.header('Cache-Control', 'private, no-store');
    if (!(await owner(c))) throw new ApiError(403, 'not_rater', 'Only Breader’s owner votes on panels.');
  };
  const votePage = (c: Context<AppEnv>) => ({ chapter: chapterOf(c.req.param('id')!), n: Number(c.req.param('n')) });

  r.get('/panels/rater', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    return c.json({ rater: await owner(c) } satisfies PanelRater);
  });

  r.get('/panels/:id/:n{[0-9]{1,4}}/votes', async (c) => {
    await rater(c);
    const { chapter, n } = votePage(c);
    const rows = await deps.db.select({ quad: panelVotes.quad, good: panelVotes.good }).from(panelVotes).where(and(eq(panelVotes.chapter, chapter), eq(panelVotes.n, n)));
    const [whole] = await deps.db.select({ good: pageVotes.good }).from(pageVotes).where(and(eq(pageVotes.chapter, chapter), eq(pageVotes.n, n)));
    return c.json({ votes: rows.map((v) => ({ quad: v.quad as Array<[number, number]>, good: v.good })), page: whole?.good ?? null } satisfies PanelVotes);
  });

  // The page whole: a vote again replaces the last; none takes it back. Safe to send twice.
  r.post('/panels/:id/:n{[0-9]{1,4}}/votes/page', async (c) => {
    await rater(c);
    const { chapter, n } = votePage(c);
    const v = parse(PageVote, await readJson(c));
    if (v.good === null) {
      await deps.db.delete(pageVotes).where(and(eq(pageVotes.chapter, chapter), eq(pageVotes.n, n)));
    } else {
      const libraryId = readSession(c, env)?.libraryId ?? null;
      await deps.db
        .insert(pageVotes)
        .values({ chapter, n, quads: v.quads, w: v.w, h: v.h, round: v.round, good: v.good, libraryId })
        .onConflictDoUpdate({ target: [pageVotes.chapter, pageVotes.n], set: { good: v.good, quads: v.quads, w: v.w, h: v.h, round: v.round, libraryId, at: new Date() } });
    }
    return c.json({ ok: true });
  });

  // A vote again replaces the last on that panel; none takes it back. Safe to send twice.
  r.post('/panels/:id/:n{[0-9]{1,4}}/votes', async (c) => {
    await rater(c);
    const { chapter, n } = votePage(c);
    const v = parse(PanelVote, await readJson(c));
    const quad = sql`${JSON.stringify(v.quad)}::jsonb`;
    if (v.good === null) {
      await deps.db.delete(panelVotes).where(and(eq(panelVotes.chapter, chapter), eq(panelVotes.n, n), eq(panelVotes.quad, quad)));
    } else {
      const libraryId = readSession(c, env)?.libraryId ?? null;
      await deps.db
        .insert(panelVotes)
        .values({ chapter, n, quad: v.quad, w: v.w, h: v.h, round: v.round, good: v.good, libraryId })
        .onConflictDoUpdate({ target: [panelVotes.chapter, panelVotes.n, panelVotes.quad], set: { good: v.good, w: v.w, h: v.h, round: v.round, libraryId, at: new Date() } });
    }
    return c.json({ ok: true });
  });

  return r;
}
