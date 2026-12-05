import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import type { MangaChapter } from '@breader/shared';
import { MemoryStore } from '../src/lib/cache.ts';
import type { Said } from '../src/manga/guess.ts';
import { makeLooks, measure, type Pages } from '../src/manga/looks.ts';

/*
 * The second look at a series of no known kind (manga/looks.ts): pages from the middle of its
 * first chapter, beside what its site says, behind the searches that find it, and kept.
 */

/** Says nothing that leans either way. */
const plain: Said = { title: 'Untitled', author: null, artist: null, genres: [], description: null };

const chapter = (id: string, n: string | null): MangaChapter => ({ id, chapter: n, volume: null, title: null, pages: 0, external: null, groups: [], at: 0 });

/** A series' chapters and pages, each page a picture whose first byte says how tall it is. */
function fakePages(opts: { chapters?: MangaChapter[]; count?: number; tall?: boolean; failChapters?: number } = {}) {
  const asked: string[] = [];
  let failing = opts.failChapters ?? 0;
  const pages: Pages = {
    async said() {
      return plain;
    },
    async chapters() {
      if (failing > 0) {
        failing -= 1;
        throw new Error('site down');
      }
      return { lang: 'en', chapters: opts.chapters ?? [chapter('c0', null), chapter('c1', '1'), chapter('c2', '2')] };
    },
    async pages() {
      return opts.count ?? 10;
    },
    async page(chapterId, n, quiet) {
      asked.push(`${chapterId}:${n}:${quiet}`);
      return { data: new Uint8Array([opts.tall ? 1 : 0]), type: 'image/png' };
    },
  };
  return { pages, asked };
}

const looksWith = (pages: Pages) =>
  makeLooks({
    pages,
    store: new MemoryStore(100),
    measure: async (pic) => {
      if (pic.data[0] === 1) return { width: 800, height: 12000, colour: 0.3 };
      return { width: 1100, height: 1600, colour: 0 };
    },
  });

describe('looks', () => {
  it('looks at 3 pages from the middle of the first numbered chapter, quietly, and keeps the guess', async () => {
    const { pages, asked } = fakePages({ tall: true });
    const looks = looksWith(pages);
    expect(await looks.kept(['sw:1:a'])).toEqual(new Map());
    looks.queue(['sw:1:a']);
    await looks.idle();
    expect(asked).toEqual(['c1:5:true', 'c1:6:true', 'c1:7:true']);
    expect(await looks.kept(['sw:1:a', 'sw:1:b'])).toEqual(new Map([['sw:1:a', 'strip']]));
  });

  it('keeps an unsure look as none, so it isn’t looked at again', async () => {
    const { pages, asked } = fakePages({ count: 1 });
    const looks = looksWith(pages);
    looks.queue(['sw:1:a']);
    await looks.idle();
    // One black and white page with nothing said: not sure enough.
    expect(asked).toEqual(['c1:0:true']);
    expect(await looks.kept(['sw:1:a'])).toEqual(new Map([['sw:1:a', null]]));
  });

  it('looks at a series in line once, however often it’s put in line', async () => {
    const { pages, asked } = fakePages({ tall: true, count: 3 });
    const looks = looksWith(pages);
    looks.queue(['sw:1:a', 'sw:1:a']);
    looks.queue(['sw:1:a']);
    await looks.idle();
    // Its middle on: pages 1 and 2 of 3.
    expect(asked).toEqual(['c1:1:true', 'c1:2:true']);
  });

  it('keeps nothing for a series it couldn’t look at, and looks again when it’s put in line again', async () => {
    const { pages, asked } = fakePages({ tall: true, failChapters: 1 });
    const looks = looksWith(pages);
    looks.queue(['sw:1:a', 'sw:1:b']);
    await looks.idle();
    // The first failed, the second was looked at all the same.
    expect(await looks.kept(['sw:1:a', 'sw:1:b'])).toEqual(new Map([['sw:1:b', 'strip']]));
    looks.queue(['sw:1:a']);
    await looks.idle();
    expect(await looks.kept(['sw:1:a'])).toEqual(new Map([['sw:1:a', 'strip']]));
    expect(asked).toHaveLength(6);
  });

  it('goes by what’s said alone for a series with no chapters', async () => {
    const { pages, asked } = fakePages({ chapters: [] });
    const looks = looksWith(pages);
    looks.queue(['sw:1:a']);
    await looks.idle();
    expect(asked).toEqual([]);
    expect(await looks.kept(['sw:1:a'])).toEqual(new Map([['sw:1:a', null]]));
  });
});

describe('measure', () => {
  const picture = async (width: number, height: number, background: { r: number; g: number; b: number }, format: 'png' | 'jpeg' = 'png') => {
    const data = await sharp({ create: { width, height, channels: 3, background } })[format]().toBuffer();
    return { data: new Uint8Array(data), type: `image/${format}` };
  };

  it('tells a page’s size and how much of it is in colour', async () => {
    expect(await measure(await picture(800, 12000, { r: 200, g: 40, b: 40 }))).toEqual({ width: 800, height: 12000, colour: 1 });
    expect(await measure(await picture(1100, 1600, { r: 120, g: 120, b: 120 }, 'jpeg'))).toEqual({ width: 1100, height: 1600, colour: 0 });
  });

  it('takes a black and white page with one channel', async () => {
    const grey = await sharp({ create: { width: 50, height: 70, channels: 3, background: { r: 9, g: 9, b: 9 } } })
      .toColourspace('b-w')
      .png()
      .toBuffer();
    expect(await measure({ data: new Uint8Array(grey), type: 'image/png' })).toEqual({ width: 50, height: 70, colour: 0 });
  });

  it('fails on what isn’t a picture', async () => {
    await expect(measure({ data: new Uint8Array([1, 2, 3]), type: 'image/png' })).rejects.toThrow();
  });
});
