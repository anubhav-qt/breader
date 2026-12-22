import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GONE_SOURCES } from '@breader/shared/extensions';
import type { Remote } from './remote';

/*
 * Copies down (books/down.ts): a series is read from its next best copy while its best is down, the
 * list is asked again as a page fails, and the reader is told to move on only when that changes
 * which copy it reads, so a series with no other copy never opens again and again.
 */

class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
vi.mock('../lib/api', () => ({ ApiError }));
// The reader hears on window; here, an event target alone.
vi.stubGlobal('window', new EventTarget());

const asked = { n: 0, places: [] as string[], fails: false };
vi.mock('../lib/mangadex', () => ({
  sources: {
    down: async () => {
      asked.n += 1;
      if (asked.fails) throw new Error('away');
      return { places: asked.places };
    },
  },
}));

const { chapterPlace, copiesOf, downPlaces, forgetDown, pageFailed, readFrom, readingFrom, siteFailed, takeMovedOff, toTell, COPY_DOWN } = await import('./down');

const source = (id: string, also: Remote[] = []): Remote => ({ kind: 'source', id, group: null, key: id, also });
const dex = (series: string, also: Remote[] = []): Remote => ({ kind: 'mangadex', series, lang: 'en', group: null, key: series, also });

const BEST = 'sw:1:YmVzdA';
const NEXT = 'sw:2:bmV4dA';
const LAST = 'sw:3:bGFzdA';
/** On a source taken away from everyone. */
const GONE = `sw:${GONE_SOURCES[0].id}:Z29uZQ`;

beforeEach(() => {
  forgetDown();
  asked.n = 0;
  asked.places = [];
  asked.fails = false;
});

describe('reading from a copy that answers', () => {
  it('reads its own copy while it is up', () => {
    const where = source(BEST, [source(NEXT)]);
    const { read, instead } = readFrom(where, new Set());
    expect(read.key).toBe(BEST);
    expect(read.also.map((r) => r.key)).toEqual([NEXT]);
    expect(instead).toBeNull();
  });

  it('reads the next best while its own is down, the rest still filling in', () => {
    const where = source(BEST, [source(NEXT), source(LAST)]);
    const { read, instead } = readFrom(where, new Set([BEST]));
    expect(read.key).toBe(NEXT);
    expect(read.also.map((r) => r.key)).toEqual([LAST]);
    expect(instead?.key).toBe(BEST);
  });

  it('skips a next best that is down too', () => {
    const where = source(BEST, [source(NEXT), source(LAST)]);
    const { read } = readFrom(where, new Set([BEST, NEXT]));
    expect(read.key).toBe(LAST);
    expect(read.also).toEqual([]);
  });

  it('keeps its own copy when no other is up', () => {
    const where = source(BEST, [source(NEXT)]);
    const { read, instead } = readFrom(where, new Set([BEST, NEXT]));
    expect(read.key).toBe(BEST);
    expect(instead).toBeNull();
  });

  it('leaves a copy filling in out while it is down', () => {
    const where = dex('md-series', [source(NEXT), source(LAST)]);
    const { read, instead } = readFrom(where, new Set([NEXT]));
    expect(read.key).toBe('md-series');
    expect(read.also.map((r) => r.key)).toEqual([LAST]);
    expect(instead).toBeNull();
  });

  it('reads the next best in place of a copy on a source taken away, with nothing said', () => {
    const where = source(GONE, [source(NEXT), source(LAST)]);
    const { read, instead } = readFrom(where, new Set());
    expect(read.key).toBe(NEXT);
    expect(read.also.map((r) => r.key)).toEqual([LAST]);
    expect(instead).toBeNull();
  });

  it('never fills in from a source taken away, and keeps a series read nowhere else', () => {
    expect(readFrom(source(BEST, [source(GONE), source(LAST)]), new Set()).read.also.map((r) => r.key)).toEqual([LAST]);
    expect(readFrom(source(GONE), new Set()).read.key).toBe(GONE);
  });

  it('names the copy a source chapter is in', () => {
    expect(chapterPlace(`${BEST}:Y2g`)).toBe(BEST);
    expect(chapterPlace(BEST)).toBeNull();
    expect(chapterPlace('a1b2-uuid')).toBeNull();
  });
});

describe('the list of copies down', () => {
  it('is asked once in a while, and again when fresh is asked for', async () => {
    asked.places = [BEST];
    const t = Date.now();
    expect([...(await downPlaces(false, t))]).toEqual([BEST]);
    await downPlaces(false, t + 1000);
    expect(asked.n).toBe(1);
    await downPlaces(true, t + 6000);
    expect(asked.n).toBe(2);
  });

  it('is empty when the server cannot say', async () => {
    asked.fails = true;
    expect((await downPlaces()).size).toBe(0);
  });

  it('tells site failures from others', () => {
    expect(siteFailed(new ApiError(503, 'manga_down', 'x'))).toBe(true);
    expect(siteFailed(new ApiError(503, 'manga_unreachable', 'x'))).toBe(true);
    expect(siteFailed(new ApiError(503, 'manga_source_down', 'x'))).toBe(true);
    expect(siteFailed(new ApiError(503, 'manga_busy', 'x'))).toBe(false);
    expect(siteFailed(new Error('offline'))).toBe(false);
  });
});

describe('a page failing while reading', () => {
  function heard() {
    const keys: string[] = [];
    const on = (e: Event) => keys.push((e as CustomEvent<{ key: string }>).detail.key);
    window.addEventListener(COPY_DOWN, on);
    return { keys, stop: () => window.removeEventListener(COPY_DOWN, on) };
  }

  it('tells the reader to move on once its copy is down', async () => {
    const where = source(BEST, [source(NEXT)]);
    const reading = readFrom(where, new Set()).read;
    readingFrom(where, reading);
    asked.places = [BEST];
    const h = heard();
    await pageFailed(new ApiError(503, 'manga_unreachable', 'x'), `${BEST}:Y2g`, where, reading);
    h.stop();
    expect(h.keys).toEqual([BEST]);
    expect(takeMovedOff(BEST)).toBe(BEST);
    expect(takeMovedOff(BEST)).toBeNull();
  });

  it('moves on once however many pages fail together, and never for a copy it moved off', async () => {
    const where = source(BEST, [source(NEXT)]);
    const reading = readFrom(where, new Set()).read;
    readingFrom(where, reading);
    asked.places = [BEST];
    const h = heard();
    const failed = new ApiError(503, 'manga_unreachable', 'x');
    await Promise.all([1, 2, 3].map(() => pageFailed(failed, `${BEST}:Y2g`, where, reading)));
    // Open again from the next copy; a late page of the old one changes nothing.
    readingFrom(where, readFrom(where, new Set([BEST])).read);
    await pageFailed(failed, `${BEST}:Y2g`, where, reading);
    h.stop();
    expect(h.keys).toEqual([BEST]);
  });

  it('moves on at its first failed page, before the server lists it, asking nothing', async () => {
    const where = source(BEST, [source(NEXT)]);
    const reading = readFrom(where, new Set()).read;
    readingFrom(where, reading);
    await downPlaces();
    const before = asked.n;
    const h = heard();
    await pageFailed(new ApiError(503, 'manga_unreachable', 'x'), `${BEST}:Y2g`, where, reading);
    h.stop();
    expect(h.keys).toEqual([BEST]);
    expect(asked.n).toBe(before);
    expect((await downPlaces()).has(BEST)).toBe(true);
  });

  it('lets a copy failed here go after an hour, when the server tries it again', async () => {
    const where = source(BEST, [source(NEXT)]);
    const reading = readFrom(where, new Set()).read;
    readingFrom(where, reading);
    await pageFailed(new ApiError(503, 'manga_unreachable', 'x'), `${BEST}:Y2g`, where, reading);
    expect((await downPlaces(false, Date.now() + 60 * 60_000 + 1)).has(BEST)).toBe(false);
  });

  it('moves on when a copy filling in a chapter goes down, naming it', async () => {
    const where = dex('md-series', [source(NEXT), source(LAST)]);
    const reading = readFrom(where, new Set()).read;
    readingFrom(where, reading);
    asked.places = [NEXT];
    const h = heard();
    await pageFailed(new ApiError(503, 'manga_unreachable', 'x'), `${NEXT}:Y2g`, where, reading);
    h.stop();
    expect(h.keys).toEqual(['md-series']);
    expect(takeMovedOff('md-series')).toBe(NEXT);
  });

  it('says nothing when no other copy is up, so it never opens again and again', async () => {
    const where = source(BEST);
    asked.places = [BEST];
    const reading = readFrom(where, new Set([BEST])).read;
    readingFrom(where, reading);
    const h = heard();
    await pageFailed(new ApiError(503, 'manga_down', 'x'), `${BEST}:Y2g`, where, reading);
    h.stop();
    expect(h.keys).toEqual([]);
  });

  it('says nothing for a failure that is not the site', async () => {
    const where = source(BEST, [source(NEXT)]);
    const reading = readFrom(where, new Set()).read;
    readingFrom(where, reading);
    asked.places = [BEST];
    const h = heard();
    await pageFailed(new ApiError(503, 'manga_busy', 'x'), `${BEST}:Y2g`, where, reading);
    h.stop();
    expect(h.keys).toEqual([]);
    expect(asked.n).toBe(0);
  });

  it('tells each switch once a visit', () => {
    expect(toTell('rec-1', 'Atsumaru')).toBe(true);
    expect(toTell('rec-1', 'Atsumaru')).toBe(false);
    expect(toTell('rec-2', 'Atsumaru')).toBe(true);
  });

  it('tells copies apart by every copy read', () => {
    expect(copiesOf(source(BEST, [source(NEXT)]))).not.toBe(copiesOf(source(BEST)));
  });
});
