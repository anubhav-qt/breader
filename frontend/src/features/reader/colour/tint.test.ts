import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MangaChapter } from '@breader/shared/manga';
import type { MangaBook, RemoteChapter } from '../../../books/types';
import { LOOK_H, LOOK_W, lookOf, type Match, type PageLooks } from './match';

/*
 * Coloured pages (tint.ts): each grey page shown from the colour copy's chapter of the same number,
 * the page there that looks the same; none where the colour copy hasn't got it.
 */

// The app's API addresses are read from where it's served, as it loads.
vi.hoisted(() => vi.stubGlobal('location', { protocol: 'http:', hostname: 'localhost' }));

/** Each page's file, by name, and how it looks. */
const looks = new Map<string, PageLooks>();
const files = new Map<string, Blob>();
const nameOf = async (b: Blob) => b.text();
const fileFor = (name: string) => {
  let f = files.get(name);
  if (!f) {
    f = new Blob([name]);
    files.set(name, f);
  }
  return f;
};

let colourList: () => Promise<MangaChapter[]> = async () => [];
const fetched: string[] = [];
const counted: Record<string, number> = {};

vi.mock('../../../books/remote', async (original) => ({
  ...(await original<typeof import('../../../books/remote')>()),
  listOf: () => colourList(),
}));
vi.mock('../../../books/kept', () => ({
  pageFor: async (chapter: string, j: number) => {
    fetched.push(`${chapter}/${j}`);
    const name = `${chapter}/${j}`;
    if (!looks.has(name)) throw new Error('No such page.');
    return fileFor(name);
  },
  countPages: async (chapter: string) => counted[chapter] ?? 0,
}));
/** Colour pages looked at, each time. */
const lookedAt: string[] = [];
/** Grey pages in colour already. */
const inColour = new Set<string>();
/** Grey pages being looked at now, per chapter, and the most at once. */
const looking = new Map<string, number>();
let mostAtOnce = 0;
vi.mock('./pictures', () => ({
  pageLooks: async (file: Blob) => {
    const name = await nameOf(file);
    const chapter = name.split('/')[0];
    if (!chapter.startsWith('g')) lookedAt.push(name);
    if (chapter.startsWith('g')) {
      const now = (looking.get(chapter) ?? 0) + 1;
      looking.set(chapter, now);
      mostAtOnce = Math.max(mostAtOnce, now);
      await new Promise((done) => setTimeout(done, 2));
      looking.set(chapter, now - 1);
    }
    return { looks: looks.get(name)!, shape: 1.4, coloured: inColour.has(name) };
  },
  drawn: async (file: Blob, match: Match) => new Blob([`${await nameOf(file)}${match.half === null ? '' : `:${match.half}`}`]),
}));

const { Tint } = await import('./tint');

/** The same numbers every run. */
function seeded(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A page's picture, small and grey: blobs of ink on paper. */
function picture(rand: () => number): number[] {
  const out = new Array<number>(LOOK_W * LOOK_H).fill(230);
  for (let blob = 0; blob < 6; blob++) {
    const cx = rand() * LOOK_W;
    const cy = rand() * LOOK_H;
    const r = 2 + rand() * 6;
    for (let y = 0; y < LOOK_H; y++) {
      for (let x = 0; x < LOOK_W; x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 < r * r) out[y * LOOK_W + x] = 20 + rand() * 40;
      }
    }
  }
  return out;
}

const rand = seeded(7);
/** A drawing, as the grey copy and the colour one have it. */
function drawing(grey: string, colour: string) {
  const p = picture(rand);
  looks.set(grey, { whole: lookOf(p), halves: null });
  looks.set(colour, { whole: lookOf(p.map((v) => v * 0.85 + 20)), halves: null });
}
/** A page only one copy has. */
function alone(name: string) {
  looks.set(name, { whole: lookOf(picture(rand)), halves: null });
}

const listed = (id: string, chapter: string | null, pages: number, external: string | null = null): MangaChapter => ({
  id, chapter, volume: null, title: null, pages, external, groups: [], at: 0,
});

const grey = (id: string, number: number | null, first: number, pages: number): RemoteChapter => ({
  id, label: `Ch. ${number}`, title: null, number, first, pages, external: null, groups: [],
});

/** The grey book: chapter 1 of 3 pages, chapter 2 of 3, chapter 3 of 2, an extra of 1, and chapter 4 of 1. */
const chapters = [grey('g1', 1, 0, 3), grey('g2', 2, 3, 3), grey('g3', 3, 6, 2), grey('gx', null, 8, 1), grey('g4', 4, 9, 1)];
const book = {
  kind: 'manga',
  remote: { chapters },
  where: (i: number) => {
    const c = chapters.find((x) => i >= x.first && i < x.first + x.pages)!;
    return { chapter: c.id, n: i - c.first };
  },
} as unknown as MangaBook;

const yes = () => true;

/** Page i in colour, by the colour page's name, or null. */
async function shown(tint: InstanceType<typeof Tint>, i: number, wanted = yes): Promise<string | null> {
  const at = book.where!(i);
  const made = await tint.page(book, i, fileFor(`${at.chapter}/${at.n}`), wanted);
  if (!made) return null;
  return nameOf(made);
}

beforeEach(() => {
  looks.clear();
  files.clear();
  fetched.length = 0;
  for (const k of Object.keys(counted)) delete counted[k];
  // Chapter 1 in colour has a cover first; chapter 2's pages are counted as they're opened; the colour
  // copy reads chapter 3 on its publisher's site; chapter 1's last grey page is the grey copy's credits.
  drawing('g1/0', 'c1/1');
  drawing('g1/1', 'c1/2');
  alone('g1/2');
  alone('c1/0');
  drawing('g2/0', 'c2/0');
  drawing('g2/1', 'c2/1');
  drawing('g2/2', 'c2/2');
  drawing('g3/0', 'c3/0');
  drawing('g3/1', 'c3/1');
  alone('gx/0');
  drawing('g4/0', 'c4/0');
  lookedAt.length = 0;
  inColour.clear();
  counted.c2 = 3;
  counted.c3 = 2;
  looking.clear();
  mostAtOnce = 0;
  colourList = async () => [listed('c1', '1', 3), listed('c2', '2', 0), listed('c3', '3', 0, 'https://publisher.example'), listed('cx', null, 1), listed('c4', '4', 1)];
});

describe('a grey page in colour', () => {
  it('is the page that looks the same in the colour copy’s chapter of the same number', async () => {
    const tint = new Tint('sw:1:colour');
    expect(await shown(tint, 0)).toBe('c1/1');
    expect(await shown(tint, 1)).toBe('c1/2');
    expect(await shown(tint, 3)).toBe('c2/0');
    expect(await shown(tint, 5)).toBe('c2/2');
  });

  it('stays grey where the colour copy hasn’t got the page, the chapter, or a number to find it by', async () => {
    const tint = new Tint('sw:1:colour');
    expect(await shown(tint, 2)).toBeNull();
    expect(await shown(tint, 6)).toBeNull();
    expect(await shown(tint, 8)).toBeNull();
    expect(fetched.some((f) => f.startsWith('c3/') || f.startsWith('cx/'))).toBe(false);
  });

  it('comes right however the pages are asked for, all at once and out of order', async () => {
    const tint = new Tint('sw:1:colour');
    const got = await Promise.all([shown(tint, 5), shown(tint, 3), shown(tint, 1), shown(tint, 4), shown(tint, 0)]);
    expect(got).toEqual(['c2/2', 'c2/0', 'c1/2', 'c2/1', 'c1/1']);
    // A chapter's pages one after another, each from where the last was found.
    expect(mostAtOnce).toBe(1);
  });

  it('is left as it is when it’s in colour already, and fetches nothing for it', async () => {
    inColour.add('g1/0');
    const tint = new Tint('sw:1:colour');
    expect(await shown(tint, 0)).toBeNull();
    expect(fetched).toEqual([]);
    expect(await shown(tint, 1)).toBe('c1/2');
  });

  it('isn’t looked for once it’s no longer wanted, and fetches nothing for it', async () => {
    const tint = new Tint('sw:1:colour');
    expect(await shown(tint, 3, () => false)).toBeNull();
    expect(fetched).toEqual([]);
    expect(await shown(tint, 3)).toBe('c2/0');
  });

  it('asks for the colour copy’s chapters again after they wouldn’t come', async () => {
    const tint = new Tint('sw:1:colour');
    const working = colourList;
    colourList = async () => { throw new Error('The site is away.'); };
    await expect(shown(tint, 0)).rejects.toThrow('The site is away.');
    colourList = working;
    expect(await shown(tint, 0)).toBe('c1/1');
  });

  it('looks at each colour page once, however often the pages either side look at it', async () => {
    const tint = new Tint('sw:1:colour');
    expect(await shown(tint, 1)).toBe('c1/2');
    expect(await shown(tint, 0)).toBe('c1/1');
    expect(lookedAt.filter((n) => n === 'c1/1')).toEqual(['c1/1']);
    expect(new Set(lookedAt).size).toBe(lookedAt.length);
  });

  it('keeps the colour pages of the chapter read and the one before only', async () => {
    const tint = new Tint('sw:1:colour');
    expect(await shown(tint, 0)).toBe('c1/1');
    expect(await shown(tint, 3)).toBe('c2/0');
    expect(await shown(tint, 0)).toBe('c1/1');
    expect(fetched.filter((f) => f === 'c1/1')).toEqual(['c1/1']);
    expect(await shown(tint, 9)).toBe('c4/0');
    expect(await shown(tint, 3)).toBe('c2/0');
    expect(fetched.filter((f) => f === 'c2/0')).toEqual(['c2/0', 'c2/0']);
  });

  it('keeps 20 colour pages of a chapter at most, letting go of the oldest first', async () => {
    const long = [grey('g5', 5, 0, 21)];
    const longBook = { kind: 'manga', remote: { chapters: long }, where: (i: number) => ({ chapter: 'g5', n: i }) } as unknown as MangaBook;
    for (let j = 0; j < 21; j++) drawing(`g5/${j}`, `c5/${j}`);
    colourList = async () => [listed('c5', '5', 21)];
    const tint = new Tint('sw:1:colour');
    const shownLong = async (i: number) => {
      const made = await tint.page(longBook, i, fileFor(`g5/${i}`), yes);
      if (!made) return null;
      return nameOf(made);
    };
    for (let i = 0; i < 21; i++) expect(await shownLong(i)).toBe(`c5/${i}`);
    expect(await shownLong(1)).toBe('c5/1');
    expect(await shownLong(0)).toBe('c5/0');
    expect(fetched.filter((f) => f === 'c5/1')).toEqual(['c5/1']);
    expect(fetched.filter((f) => f === 'c5/0')).toEqual(['c5/0', 'c5/0']);
  });

  it('stays grey for a colour chapter with no pages, and for one whose pages won’t come', async () => {
    counted.c2 = 0;
    const tint = new Tint('sw:1:colour');
    expect(await shown(tint, 3)).toBeNull();
    looks.delete('c1/1');
    looks.delete('c1/2');
    expect(await shown(tint, 0)).toBeNull();
  });
});
