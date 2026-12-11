import { MANGA_KINDS, namesIn, sameSeries, type MangaChapter, type MangaCopies, type MangaFound, type MangaKind, type MangaSort, type Placed } from '@breader/shared';
import { freshly } from '../lib/cache.ts';
import { withoutModels } from '../lib/unasked.ts';
import { log } from '../log.ts';
import { FRESH_ANYWAY, FRESH_FOR } from './covers.ts';
import type { Manga } from './index.ts';

/*
 * Once a day, at 04:00 in India (22:30 UTC), Browse's first screens are fetched ahead of readers: the first
 * 100 series in each order (Popular, Updated, Top rated), with every kind on and with each kind
 * alone, in English and without 18+ or doujinshi, as Browse first opens. Then, for each series,
 * what its sheet asks for: the series, the other places it's in, each place's copies measured, its
 * chapters and its cover, and what Read opens on: a source's first two chapters, their pages
 * counted. Everything it touches is brought up to date and kept on for days
 * (lib/cache.ts), so readers are given it straight away, and what they open is fetched again
 * behind them. Covers are fetched again by the list they're in, a series in several by the one
 * whose covers change most (covers.ts). One call at a time, with a pause between series, so
 * readers' own calls go first.
 */

const SORTS: MangaSort[] = ['popular', 'latest', 'rated'];
/** Every kind together, as Browse opens, and each alone. */
const KINDS: MangaKind[][] = [[...MANGA_KINDS], ...MANGA_KINDS.map((k) => [k])];
/** Series fetched in each list. */
const FIRST = 100;
/** Lots a list asks for at most, should many come short. */
const MOST_LOTS = 20;
/** The other places a series' sheet looks for it in: the first three lots of a search for its title (frontend copies.ts). */
const PLACE_LOTS = 3;
const LANG = 'en';
/** Between series, so a reader's calls never wait long behind these. */
const BREATHER = 1_000;
/** A cover due within this is fetched again now, so a daily run never finds one a few minutes short of its day. */
const COVER_EARLY = 6 * 3_600_000;

export interface Prefetched {
  lists: number;
  series: number;
  places: number;
  failed: number;
  minutes: number;
}

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((done) => {
    const t = setTimeout(done, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); done(); }, { once: true });
  });

/** What a search found, as Browse's cards: each series with every place it was found in. */
export function cardsOf(items: MangaFound[]): MangaFound[][] {
  const cards: MangaFound[][] = [];
  for (const f of items) {
    const card = cards.find((c) => sameSeries(c, f));
    if (card) card.push(f);
    else cards.push([f]);
  }
  return cards;
}

/** The first FIRST cards of one of Browse's lists. */
async function list(manga: Manga, sort: MangaSort, kinds: MangaKind[], signal?: AbortSignal): Promise<MangaFound[][]> {
  const items: MangaFound[] = [];
  let next: string | undefined = undefined;
  for (let lot = 0; lot < MOST_LOTS && !signal?.aborted; lot++) {
    const r = await manga.search({ lang: LANG, sort, adult: false, doujinshi: false, kinds, next });
    for (const f of r.items) {
      if (!items.some((x) => x.card.id === f.card.id)) items.push(f);
    }
    if (!r.next || cardsOf(items).length >= FIRST) break;
    // Every place late: it's where it was, and asking at once would only say so again.
    if (r.next === next && r.items.length === 0) await sleep(5_000, signal);
    next = r.next;
  }
  return cardsOf(items).slice(0, FIRST);
}


/**
 * What a series' sheet asks for, its covers kept for freshFor (covers.ts; null: as long as they are); adult: as an 18+ reader's
 * sheet asks (the manga walk's 18+ lists). Returns how many places it's in, how many of the asks failed,
 * and whether the series itself was found (ok).
 */
export async function sheet(manga: Manga, card: MangaFound[], freshFor: number | null, adult = false): Promise<{ places: number; failed: number; ok: boolean }> {
  let failed = 0;
  const step = async (what: () => Promise<unknown>) => {
    try {
      await what();
    } catch (err) {
      failed += 1;
      log.debug({ err }, 'a prefetch step failed');
    }
  };
  const main = card[0];
  if (main.kind === 'mangadex') await step(() => manga.series(main.card.id, adult));
  else await step(() => manga.sourceSeries(main.card.id, adult));
  const ok = failed === 0;

  // The other places it's in.
  const places = [...card];
  const names = namesIn(card);
  let next: string | undefined = undefined;
  let searched = false;
  for (let lot = 0; lot < PLACE_LOTS; lot++) {
    let r;
    try {
      r = await manga.search({ q: main.card.title, lang: LANG, adult, doujinshi: true, names: names.length > 0 ? names : undefined, next });
      searched = true;
    } catch (err) {
      failed += 1;
      log.debug({ err }, 'a prefetch step failed');
      break;
    }
    for (const f of r.items) {
      if (places.some((x) => x.card.id === f.card.id)) continue;
      if (sameSeries(places, f)) places.push(f);
    }
    if (!r.next) break;
    next = r.next;
  }

  const placed: Placed[] = [];
  for (const f of places) {
    const id = f.card.id;
    let copies: MangaCopies | null = null;
    if (freshFor !== null) await step(() => manga.coversFor(id, freshFor));
    // A cover's every width is made at once (covers.ts).
    if (f.kind === 'mangadex') {
      const file = f.card.cover;
      if (file) await step(() => manga.cover(id, file, '512', COVER_EARLY));
      await step(() => manga.chapters(id, LANG));
      await step(async () => {
        copies = await manga.copies(id, LANG);
      });
    } else {
      if (f.card.cover) await step(() => manga.sourceCover(id, '512', COVER_EARLY));
      let chapters: MangaChapter[] = [];
      await step(async () => {
        chapters = (await manga.sourceChapters(id)).chapters;
      });
      // Read from the start, the reader opens on the first two chapters' pages, counted here first.
      for (const c of chapters.slice(0, 2)) await step(() => manga.sourcePages(c.id));
      await step(async () => {
        copies = await manga.copies(id, '');
      });
    }
    placed.push({ found: f, copies });
  }
  // Kept for its page to read from at once (GET /manga/series/:id/places): only once a search found where else it is.
  if (searched) {
    try {
      manga.keepPlaces({ places: placed, lang: LANG });
    } catch (err) {
      log.debug({ err }, 'a series’ places couldn’t be kept');
    }
  }
  return { places: places.length, failed, ok };
}

/** Browse's first screens and their series, fetched ahead of readers. */
export function prefetch(manga: Manga, signal?: AbortSignal): Promise<Prefetched> {
  // Grouping and checking wait for a reader (lib/unasked.ts).
  return withoutModels(() => freshly(async () => {
    const started = Date.now();
    const out: Prefetched = { lists: 0, series: 0, places: 0, failed: 0, minutes: 0 };
    // Every list first, so a series in several is known by all of them: fetched once, its covers
    // kept for the shortest of their times.
    const series: Array<{ card: MangaFound[]; freshFor: number }> = [];
    const byId = new Map<string, (typeof series)[number]>();
    for (const kinds of KINDS) {
      for (const sort of SORTS) {
        if (signal?.aborted) break;
        let cards: MangaFound[][];
        try {
          cards = await list(manga, sort, kinds, signal);
          out.lists += 1;
        } catch (err) {
          out.failed += 1;
          log.warn({ err, sort, kinds }, 'a list couldn’t be prefetched');
          continue;
        }
        const freshFor = FRESH_FOR[sort] ?? FRESH_ANYWAY;
        for (const card of cards) {
          let one = card.map((f) => byId.get(f.card.id)).find((x) => x !== undefined);
          if (one) one.freshFor = Math.min(one.freshFor, freshFor);
          else {
            one = { card, freshFor };
            series.push(one);
          }
          for (const f of card) byId.set(f.card.id, one);
        }
      }
    }
    for (const { card, freshFor } of series) {
      if (signal?.aborted) break;
      const r = await sheet(manga, card, freshFor);
      out.series += 1;
      out.places += r.places;
      out.failed += r.failed;
      await sleep(BREATHER, signal);
    }
    out.minutes = Math.round((Date.now() - started) / 60_000);
    return out;
  }));
}

/** When it runs: 04:00 in India, quiet there, after the worker's 03:00 backup. In UTC, so the server's TZ doesn't matter. */
const AT_UTC = { hour: 22, minute: 30 };

/** How long until the next run. */
export function untilPrefetch(now = new Date()): number {
  const at = new Date(now);
  at.setUTCHours(AT_UTC.hour, AT_UTC.minute, 0, 0);
  if (at.getTime() <= now.getTime()) at.setUTCDate(at.getUTCDate() + 1);
  return at.getTime() - now.getTime();
}
