import { describe, expect, it } from 'vitest';
import { compare, isSpread, likeness, LOOK_H, LOOK_W, lookOf, Matcher, MAYBE, tryOrder, type PageLooks } from './match';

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

const SIZE = LOOK_W * LOOK_H;

/** A page's picture, small and grey: blobs of ink on paper. */
function picture(rand: () => number): number[] {
  const out = new Array<number>(SIZE).fill(230);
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

/** The same page in another copy: lighter or darker, a little noisy. */
function another(page: number[], rand: () => number): number[] {
  return page.map((v) => Math.min(255, Math.max(0, v * 0.9 + 15 + (rand() - 0.5) * 30)));
}

const single = (page: number[]): PageLooks => ({ whole: lookOf(page), halves: null });
/** A spread of two pages, right then left. */
const spread = (right: number[], left: number[]): PageLooks => ({ whole: lookOf(picture(seeded(99))), halves: [lookOf(right), lookOf(left)] });

/** A colour chapter of these pages, and how many times each was fetched. */
function chapter(pages: PageLooks[]) {
  const asked: number[] = [];
  const at = async (j: number) => {
    asked.push(j);
    return pages[j] ?? null;
  };
  return { at, asked };
}

describe('a page’s look', () => {
  it('is the same lighter or darker, and nothing like another page', () => {
    const rand = seeded(1);
    const page = picture(rand);
    expect(likeness(lookOf(page), lookOf(page.map((v) => v * 0.8 + 30)))).toBeGreaterThan(0.99);
    expect(likeness(lookOf(page), lookOf(another(page, rand)))).toBeGreaterThan(0.9);
    expect(likeness(lookOf(page), lookOf(picture(rand)))).toBeLessThan(MAYBE);
  });

  it('is alike to nothing for a page all one shade', () => {
    const blank = lookOf(new Array<number>(SIZE).fill(255));
    expect(blank.every((v) => v === 0)).toBe(true);
    expect(likeness(blank, lookOf(picture(seeded(2))))).toBe(0);
  });

  it('says a picture much wider than tall is a spread', () => {
    expect(isSpread(1600, 1200)).toBe(true);
    expect(isSpread(1000, 1000)).toBe(false);
    expect(isSpread(800, 1200)).toBe(false);
  });
});

describe('the pages tried', () => {
  it('go from where it’s expected outwards, within the pages allowed', () => {
    expect(tryOrder(5, 0, 20).slice(0, 5)).toEqual([5, 6, 4, 7, 3]);
    expect(tryOrder(1, 0, 3)).toEqual([1, 2, 0, 3]);
    expect(tryOrder(10, 0, 30)).toHaveLength(17);
  });
});

describe('comparing two pages', () => {
  const rand = seeded(3);
  const a = picture(rand);
  const b = picture(rand);

  it('finds a grey page in either half of a colour spread, but not the half another page has', () => {
    const colour = spread(another(a, rand), another(b, rand));
    expect(compare(single(b), colour).half).toBe(1);
    expect(compare(single(a), colour).half).toBe(0);
    expect(compare(single(a), colour, 0).score).toBeLessThan(MAYBE);
  });

  it('only ever finds a grey spread in a colour spread', () => {
    expect(compare(spread(a, b), single(a)).score).toBe(-1);
    const both = spread(a, b);
    expect(compare(both, both).score).toBeGreaterThan(0.99);
  });
});

describe('matching a grey chapter to a colour one', () => {
  /** Ten pages, and their colour copy. */
  function pages(n: number, seed: number) {
    const rand = seeded(seed);
    const grey = Array.from({ length: n }, () => picture(rand));
    const colour = grey.map((p) => another(p, rand));
    return { grey, colour, rand };
  }

  it('pairs the same pages in the same order, asking one colour page each', async () => {
    const { grey, colour } = pages(10, 4);
    const c = chapter(colour.map(single));
    const m = new Matcher(10, 10, c.at);
    for (let k = 0; k < 10; k++) expect(await m.match(k, single(grey[k]))).toEqual({ page: k, half: null });
    expect(c.asked).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('leaves a grey page the colour copy hasn’t got grey, and finds the rest past it', async () => {
    const { grey, colour, rand } = pages(10, 5);
    // A credits page in the grey copy alone.
    const credits = picture(rand);
    const withCredits = [...grey.slice(0, 3), credits, ...grey.slice(3)];
    const m = new Matcher(11, 10, chapter(colour.map(single)).at);
    const got = [];
    for (let k = 0; k < 11; k++) got.push((await m.match(k, single(withCredits[k])))?.page ?? null);
    expect(got).toEqual([0, 1, 2, null, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('finds the pages one on when the colour copy has a page of its own first', async () => {
    const { grey, colour, rand } = pages(8, 6);
    const m = new Matcher(8, 9, chapter([single(picture(rand)), ...colour.map(single)]).at);
    for (let k = 0; k < 8; k++) expect((await m.match(k, single(grey[k])))?.page).toBe(k + 1);
  });

  it('finds two grey pages in the halves of one colour spread, right then left', async () => {
    const { grey, colour } = pages(8, 7);
    const looks = [...colour.slice(0, 4).map(single), spread(colour[4], colour[5]), ...colour.slice(6).map(single)];
    const m = new Matcher(8, 7, chapter(looks).at);
    const got = [];
    for (let k = 0; k < 8; k++) got.push(await m.match(k, single(grey[k])));
    expect(got[4]).toEqual({ page: 4, half: 0 });
    expect(got[5]).toEqual({ page: 4, half: 1 });
    expect(got[6]).toEqual({ page: 5, half: null });
    expect(got[7]).toEqual({ page: 6, half: null });
  });

  it('never pairs a page back past one found before it, or on past one after, asked in any order', async () => {
    const { grey, colour } = pages(12, 8);
    // Page 6 of the colour copy looks like grey page 2 too: only order tells them apart.
    const looks = colour.map(single);
    looks[6] = single(colour[2]);
    const m = new Matcher(12, 12, chapter(looks).at);
    expect((await m.match(9, single(grey[9])))?.page).toBe(9);
    expect((await m.match(1, single(grey[1])))?.page).toBe(1);
    expect((await m.match(2, single(grey[2])))?.page).toBe(2);
    expect((await m.match(5, single(grey[5])))?.page).toBe(5);
  });

  it('gives nothing for a page a colour chapter of none has, or whose colour pages won’t open', async () => {
    const { grey } = pages(3, 9);
    expect(await new Matcher(3, 0, chapter([]).at).match(0, single(grey[0]))).toBeNull();
    expect(await new Matcher(3, 3, async () => null).match(1, single(grey[1]))).toBeNull();
  });

  it('asks a page once, and gives the same answer again', async () => {
    const { grey, colour } = pages(4, 10);
    const c = chapter(colour.map(single));
    const m = new Matcher(4, 4, c.at);
    const first = await m.match(2, single(grey[2]));
    const again = await m.match(2, single(grey[0]));
    expect(again).toEqual(first);
    expect(c.asked).toEqual([2]);
  });
});
