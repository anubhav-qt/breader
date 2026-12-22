import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GONE_SOURCES } from '@breader/shared/extensions';
import { PLACE_PER, placeKey, type MangaChapter } from '@breader/shared/manga';
import type { BookRecord, MangaBook } from './types';

/*
 * A series read from a catalogue: how far through it a kept place is, by its chapter, however many
 * chapters it has now and whichever of them are open.
 */

const PAGES = 20;
let list: MangaChapter[] = [];
/** The covers the sites send, by their path, and each path asked. */
let covers: Record<string, Blob> = {};
let coversAsked: string[] = [];
/** Each site's series whose chapters were asked for. */
let chaptersAsked: string[] = [];

vi.mock('../lib/mangadex', () => ({
  mangadex: { chapters: async () => ({ chapters: list }), series: async () => { throw new Error('away'); } },
  sources: {
    chapters: async (id: string) => {
      chaptersAsked.push(id);
      return { chapters: list };
    },
    series: async () => { throw new Error('away'); },
    down: async () => ({ places: [] }),
    cover: async (path: string) => {
      coversAsked.push(path);
      return covers[path];
    },
  },
}));
vi.mock('../lib/store', () => ({ store: { get: async () => undefined, set: async () => {} } }));
vi.mock('../lib/api', () => ({ ApiError: class ApiError extends Error {}, OfflineError: class OfflineError extends Error {} }));
vi.mock('./kept', () => ({ countPages: async () => PAGES, keptNote: async () => ({}), pageFor: async () => new Blob() }));
vi.stubGlobal('window', new EventTarget());

const { openRemote, remoteCover, wholeSeries } = await import('./remote');

const chapter = (id: string, n: number | null, pages: number): MangaChapter => ({
  id, chapter: n === null ? null : String(n), volume: null, title: null, pages, external: null, groups: [{ id: 'g', name: 'G' }], at: n ?? 0,
});
const rec = (url: string): BookRecord => ({
  id: 's', title: 'S', author: '', format: 'CBZ', source: 'remote', url, shared: false, addedAt: 1, words: 0, color: 'rose', progress: 0, line: '', lastOpened: 1,
});
const block = (ch: number, page = 0) => (placeKey(ch) + 1) * PLACE_PER + page;
const at = (ch: number, page = 0) => ({ section: 0, block: block(ch, page), offset: 0 });

describe('a series from a source, a few chapters open', () => {
  const count = 12;
  const open = (ch: number): Promise<MangaBook> => openRemote(rec('sw:1:c2VyaWVz'), at(ch));

  beforeEach(() => {
    list = Array.from({ length: count }, (_, i) => chapter(`sw:c${i + 1}`, i + 1, 0));
  });

  it('says how far through all its chapters a place is, open or not', async () => {
    const book = await open(6);
    expect(book.progressAt!(block(6, 10))).toBeCloseTo((5 + 10 / PAGES) / count);
    // The same as the page itself says.
    const page = book.locate!(at(6, 10));
    expect(book.progressAt!(block(6, 10))).toBeCloseTo(book.progressOf!(page, false));
    // Chapters 1 and 11 aren't open: where they start.
    expect(book.progressAt!(block(1, 7))).toBe(0);
    expect(book.progressAt!(block(11, 7))).toBeCloseTo(10 / count);
  });

  it('takes a chapter that’s gone as the next one, and one not out yet as the end', async () => {
    list = list.filter((c) => c.chapter !== '4');
    const book = await open(6);
    expect(book.progressAt!(block(4, 7))).toBeCloseTo(3 / (count - 1));
    expect(book.progressAt!(block(13))).toBe(1);
  });

  it('puts a page past its chapter’s last at the chapter’s end', async () => {
    const book = await open(6);
    expect(book.progressAt!(block(6, 999))).toBeCloseTo(6 / count);
  });
});

describe('a series from MangaDex, all of it open', () => {
  it('goes by its pages', async () => {
    list = [chapter('a', 1, 10), chapter('b', 2, 30), chapter('c', null, 10)];
    const book = await openRemote(rec('mangadex:12345678-1234-1234-1234-123456789012'));
    expect(book.pages).toBe(50);
    expect(book.progressAt!(block(2, 15))).toBeCloseTo(25 / 50);
    expect(book.progressAt!(block(2, 999))).toBeCloseTo(40 / 50);
    expect(book.progressAt!(block(3))).toBe(1);
    // An extra comes after the numbered chapters, and says how many came before it.
    expect(book.readBefore!({ section: 41, block: 0, offset: 0 })).toBe(2);
  });
});

describe('a series’ cover', () => {
  const ATSUMARU = 'sw:1:YXRzdQ';
  const MANGAHERE = 'sw:2:aGVyZQ';

  beforeEach(() => {
    covers = {};
    coversAsked = [];
  });

  it('comes from the next copy when its own site sends none', async () => {
    const picture = new Blob(['cover']);
    covers = { [`/v1/manga/source/${MANGAHERE}/cover`]: picture };
    expect(await remoteCover(`${ATSUMARU}|${MANGAHERE}`)).toBe(picture);
    expect(coversAsked).toEqual([`/v1/manga/source/${ATSUMARU}/cover`, `/v1/manga/source/${MANGAHERE}/cover`]);
  });

  it('asks no other copy when its own comes, and is none when no copy has one', async () => {
    const picture = new Blob(['cover']);
    covers = { [`/v1/manga/source/${ATSUMARU}/cover`]: picture };
    expect(await remoteCover(`${ATSUMARU}|${MANGAHERE}`)).toBe(picture);
    expect(coversAsked).toHaveLength(1);
    covers = {};
    expect(await remoteCover(`${ATSUMARU}|${MANGAHERE}`)).toBeUndefined();
    expect(await remoteCover(undefined)).toBeUndefined();
  });
});

describe('a series kept whole', () => {
  it('comes from the next copy when its own source was taken away, kept under its own name', async () => {
    list = [chapter('sw:c1', 1, 0), chapter('sw:c2', 2, 0)];
    chaptersAsked = [];
    const gone = `sw:${GONE_SOURCES[0].id}:Z29uZQ`;
    const whole = await wholeSeries(`${gone}|sw:2:bmV4dA`);
    expect(whole.chapters).toHaveLength(2);
    expect(chaptersAsked).toEqual(['sw:2:bmV4dA']);
    expect(whole.key).toBe(gone);
  });
});
