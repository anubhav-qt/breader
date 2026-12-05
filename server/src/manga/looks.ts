import type { MangaChapter, MangaChapters, MangaGuess } from '@breader/shared';
import type { Store } from '../lib/cache.ts';
import { log } from '../log.ts';
import { sharp } from './covers.ts';
import type { Picture } from './disk.ts';
import { guessOf, pagesLean, saidLean, type PageLook, type Said } from './guess.ts';

/*
 * A second look at a site series of no known kind: a few pages from the middle of its first
 * chapter (guess.ts's pagesLean) beside what its site says of it. Searches put such series in line
 * and get on at once; the pages are fetched behind them, one series at a time, and the guess is
 * kept, so the next search and its page have it. A series that couldn't be looked at is put in
 * line again by the next search that finds it.
 */

/** How long a look is kept: what a series' first chapter looks like doesn't change. */
export const LOOK_KEPT = 180 * 24 * 3_600_000;
/** How many pages from the middle of the first chapter are looked at. */
const PAGES_LOOKED = 3;
/** Wider or taller pages are measured this small: colour and shape are all that's wanted. */
const MEASURE_WIDTH = 64;
const MEASURE_MOST_HEIGHT = 1280;
/** A pixel this far between its strongest and weakest colour is in colour. */
const CHROMA = 40;

/** What the looks need of the Suwayomi client (suwayomi.ts). */
export interface Pages {
  said(id: string): Promise<Said>;
  chapters(id: string): Promise<MangaChapters>;
  pages(chapterId: string): Promise<number>;
  /** quiet: kept without counting as read (disk.ts). */
  page(chapterId: string, n: number, quiet?: boolean): Promise<Picture>;
}

export interface Looks {
  /** The guesses kept for these series, by id: a guess, or null when even the pages left it unsure. */
  kept(ids: string[]): Promise<Map<string, MangaGuess | null>>;
  /** These series in line to be looked at, each not kept or in line already. */
  queue(ids: string[]): void;
  /** Done when the line is empty (tests). */
  idle(): Promise<void>;
}

interface Kept {
  guess: MangaGuess | null;
}

function keyOf(id: string): string {
  return `manga:v1:look:${id}`;
}

function isKept(x: unknown): x is Kept {
  if (!x || typeof x !== 'object') return false;
  const guess = (x as { guess?: unknown }).guess;
  return guess === null || guess === 'manga' || guess === 'strip';
}

/** The first chapter: the lowest numbered (the list is in order), else the first listed. */
function firstOf(chapters: MangaChapter[]): MangaChapter | null {
  for (const c of chapters) {
    if (c.chapter !== null) return c;
  }
  return chapters[0] ?? null;
}

/** A page's size and how much of it is in colour; null when it can't be read. */
export async function measure(pic: Picture): Promise<PageLook | null> {
  const s = await sharp();
  if (!s) return null;
  const meta = await s(pic.data, { failOn: 'none' }).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width === 0 || height === 0) return null;
  let small = Math.round((MEASURE_WIDTH * height) / width);
  small = Math.max(1, Math.min(MEASURE_MOST_HEIGHT, small));
  const { data, info } = await s(pic.data, { failOn: 'none' })
    .removeAlpha()
    .toColourspace('srgb')
    .resize(MEASURE_WIDTH, small, { fit: 'fill' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels < 3) return { width, height, colour: 0 };
  let coloured = 0;
  const pixels = info.width * info.height;
  for (let i = 0; i < pixels; i += 1) {
    const at = i * info.channels;
    const r = data[at];
    const g = data[at + 1];
    const b = data[at + 2];
    if (Math.max(r, g, b) - Math.min(r, g, b) > CHROMA) coloured += 1;
  }
  return { width, height, colour: coloured / pixels };
}

export function makeLooks(opts: { pages: Pages; store: Store; measure?: (pic: Picture) => Promise<PageLook | null> }): Looks {
  const measureOne = opts.measure ?? measure;
  const line: string[] = [];
  const lined = new Set<string>();
  let running: Promise<void> | null = null;

  /** The pages from the middle of a series' first chapter, as far as they could be measured. */
  async function pagesOf(id: string): Promise<PageLook[]> {
    const { chapters } = await opts.pages.chapters(id);
    const first = firstOf(chapters);
    if (!first) return [];
    const count = await opts.pages.pages(first.id);
    const start = Math.floor(count / 2);
    const out: PageLook[] = [];
    for (let n = start; n < Math.min(count, start + PAGES_LOOKED); n += 1) {
      const look = await measureOne(await opts.pages.page(first.id, n, true));
      if (look) out.push(look);
    }
    return out;
  }

  async function look(id: string): Promise<void> {
    const said = await opts.pages.said(id);
    const pages = await pagesOf(id);
    const guess = guessOf(saidLean(said) + pagesLean(pages));
    await opts.store.set(keyOf(id), { guess } satisfies Kept, LOOK_KEPT);
    log.info({ id, guess, pages: pages.length }, 'looked at a series of no known kind');
  }

  async function run(): Promise<void> {
    while (line.length > 0) {
      const id = line.shift() as string;
      try {
        await look(id);
      } catch (err) {
        log.warn({ err, id }, 'couldn’t look at a series of no known kind, so it’s looked at when next found');
      } finally {
        lined.delete(id);
      }
    }
  }

  return {
    async kept(ids) {
      const out = new Map<string, MangaGuess | null>();
      await Promise.all(
        ids.map(async (id) => {
          const got = await opts.store.get(keyOf(id));
          if (isKept(got)) out.set(id, got.guess);
        }),
      );
      return out;
    },

    queue(ids) {
      for (const id of ids) {
        if (lined.has(id)) continue;
        lined.add(id);
        line.push(id);
      }
      if (running || line.length === 0) return;
      running = run().finally(() => {
        running = null;
      });
    },

    async idle() {
      while (running) await running;
    },
  };
}
