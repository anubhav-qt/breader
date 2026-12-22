import { describe, expect, it } from 'vitest';
import { PLACE_PER, placeChapter, placeKey } from '@breader/shared/manga';
import { finishedMark, laterMark, markTracker, opensAtMark, seriesLayout, type Place } from './mark';
import type { LoadedBook, ReadMark, ReadState } from './types';

/*
 * A manga series' mark as chapters are added to it, or it's read from a copy with more of them: the
 * same place is then a smaller share of the series, and the mark still goes on with the reader.
 */

const PAGES = 20;
const WORDS_A_PAGE = 60;

/** Page `page` of chapter `ch`, in a series with `count` chapters, as the manga view tells it. */
function place(ch: number, page: number, count: number): Place {
  const block = (placeKey(ch) + 1) * PLACE_PER + page;
  let progress = Math.min(0.9999, (ch - 1 + page / PAGES) / count);
  if (ch === count && page === PAGES - 1) progress = 1;
  return { pos: { section: page, block, offset: 0 }, progress, line: `Ch. ${ch}`, screen: WORDS_A_PAGE };
}

/** The series laid out with `count` chapters: how far through it a place is now. */
const layout = (count: number) => ({
  progressAt(block: number) {
    const ch = placeChapter({ block })!;
    if (ch > count) return 1;
    // One not there is the next one's start: an extra's place, just before the next chapter.
    if (!Number.isInteger(ch)) return (Math.ceil(ch) - 1) / count;
    return (ch - 1 + Math.min(1, (block % PLACE_PER) / PAGES)) / count;
  },
});

/** A device: what it keeps for the series, and a clock with time to read each page. */
function device() {
  let clock = 0;
  let kept: ReadState | undefined;

  /** Opens at `from`, then reads page by page to `to`. */
  function read(from: [number, number], to: [number, number], count: number): ReadMark {
    const tracker = markTracker(kept?.mark, count * PAGES * WORDS_A_PAGE, layout(count));
    const start = place(from[0], from[1], count);
    const atMark = opensAtMark(kept && { ...kept, pos: start.pos });
    let mark: ReadMark | undefined;
    for (let ch = from[0]; ch <= to[0]; ch += 1) {
      let first = 0;
      let last = PAGES - 1;
      if (ch === from[0]) first = from[1];
      if (ch === to[0]) last = to[1];
      for (let page = first; page <= last; page += 1) {
        const p = place(ch, page, count);
        clock += 8000;
        if (mark === undefined && atMark) mark = tracker.open(p, clock);
        else mark = tracker.step(p, clock);
        kept = { pos: p.pos, progress: p.progress, line: p.line, lastOpened: clock, mark };
      }
    }
    return mark!;
  }

  return { read, mark: () => kept?.mark, keep: (mark: ReadMark) => { kept = { ...kept!, mark }; } };
}

const chapterOf = (mark: ReadMark | undefined) => placeChapter(mark?.pos);

describe('a series’ mark as new chapters come', () => {
  it('goes on with a reader who had read all there was, a new chapter at a time', () => {
    const d = device();
    d.read([1, 0], [10, PAGES - 1], 10);
    expect(d.mark()).toMatchObject({ progress: 1 });
    for (let count = 11; count <= 15; count += 1) {
      const mark = d.read([count - 1, PAGES - 1], [count, PAGES - 1], count);
      expect(chapterOf(mark)).toBe(count);
      expect(mark.progress).toBe(1);
      expect(mark.n).toBeUndefined();
    }
  });

  it('is unfinished again from the first page of a new chapter', () => {
    const d = device();
    d.read([1, 0], [10, PAGES - 1], 10);
    const mark = d.read([10, PAGES - 1], [11, 0], 11);
    expect(chapterOf(mark)).toBe(11);
    expect(mark.progress).toBeCloseTo(10 / 11);
  });

  it('stays finished while its last chapter is looked at again', () => {
    const d = device();
    d.read([1, 0], [10, PAGES - 1], 10);
    const mark = d.read([10, 3], [10, PAGES - 1], 11);
    expect(chapterOf(mark)).toBe(10);
    expect(mark.progress).toBe(1);
  });

  it('goes on from near the end once ten more chapters are out', () => {
    const d = device();
    d.read([1, 0], [49, 10], 50);
    const mark = d.read([49, 10], [55, 5], 60);
    expect(chapterOf(mark)).toBe(55);
    // What the server had is behind it, however far through it was then.
    const server = { pos: place(49, 10, 50).pos, progress: place(49, 10, 50).progress, line: '' };
    expect(laterMark(mark, server, true)).toBe(mark);
    expect(laterMark(server, mark, true)).toBe(mark);
  });

  it('that stood still before goes on at the first page read', () => {
    // Left at chapter 49 of 50 while the reader went on to 55 of 60.
    const d = device();
    d.read([1, 0], [49, 10], 50);
    const stuck = d.mark()!;
    d.read([49, 10], [55, 5], 60);
    d.keep(stuck);
    const opened = d.read([55, 5], [55, 5], 60);
    expect(chapterOf(opened)).toBe(49);
    d.keep(stuck);
    expect(chapterOf(d.read([55, 5], [55, 6], 60))).toBe(55);
  });
});

describe('a series that opens where the reader left it, its mark left behind', () => {
  const stuckAt = (ch: number, page: number, count: number): ReadMark => {
    const p = place(ch, page, count);
    return { pos: p.pos, progress: p.progress, line: p.line };
  };
  const tracker = (mark: ReadMark, count: number) => markTracker(mark, count * PAGES * WORDS_A_PAGE, layout(count));

  it('is read to the end of what’s out as it opens there', () => {
    // Finished at chapter 10, then five more came and were read.
    const end = place(15, PAGES - 1, 15);
    expect(chapterOf(tracker(stuckAt(10, PAGES - 1, 10), 15).step(end, 0))).toBe(15);
  });

  it('waits for three screens when the reader picked the chapter it opens at', () => {
    const t = tracker(stuckAt(10, PAGES - 1, 10), 20);
    t.step(place(15, 0, 20), 0, true);
    expect(chapterOf(t.step(place(15, 1, 20), 8000))).toBe(10);
    let mark = t.get();
    for (let page = 2; page <= 9; page += 1) mark = t.step(place(15, page, 20), page * 8000);
    expect(chapterOf(mark)).toBe(15);
  });

  it('takes a new chapter picked right after the last one read as read on to', () => {
    const t = tracker(stuckAt(10, PAGES - 1, 10), 12);
    t.step(place(11, 0, 12), 0, true);
    expect(chapterOf(t.step(place(11, 1, 12), 8000))).toBe(11);
  });

  it('counts a jump ahead as one while the series is as long as it was', () => {
    const t = tracker(stuckAt(10, 5, 60), 60);
    t.step(place(30, 3, 60), 0);
    expect(chapterOf(t.step(place(30, 4, 60), 8000))).toBe(10);
  });
});

describe('a series’ mark in an extra with no number', () => {
  /** A page of the extra at the end of a series with `count` numbered chapters. */
  const extra = (page: number, count: number): Place => ({
    pos: { section: count * PAGES + page, block: 0, offset: 0 }, progress: (count + page / PAGES) / (count + 1), line: 'Extra', chapters: count, screen: WORDS_A_PAGE,
  });

  it('goes on into the extra, and from it into the next chapter once that’s out', () => {
    const t = markTracker(undefined, 11 * PAGES * WORDS_A_PAGE, layout(10));
    t.step(place(10, PAGES - 1, 11), 0);
    expect(t.step(extra(0, 10), 8000)).toMatchObject({ line: 'Extra', chapters: 10 });
    const read = t.step(extra(1, 10), 16_000);
    // Opened at chapter 11, which came since: it's right after what was read.
    const next = markTracker(read, 12 * PAGES * WORDS_A_PAGE, layout(12));
    next.step(place(11, 0, 12), 0, true);
    const mark = next.step(place(11, 1, 12), 8000);
    expect(chapterOf(mark)).toBe(11);
    expect(mark.chapters).toBeUndefined();
  });
});

describe('a series’ mark heard from another device while it’s open', () => {
  it('is taken when its chapter is later, however far through it was', () => {
    const mine = { ...place(49, 10, 50), line: 'mine' };
    const theirs = { ...place(55, 5, 60), line: 'theirs' };
    const t = markTracker(mine, 60 * PAGES * WORDS_A_PAGE, layout(60));
    t.follow(theirs);
    expect(t.get()).toBe(theirs);
    t.follow(mine);
    expect(t.get()).toBe(theirs);
  });
});

describe('a series opened at its mark', () => {
  const open = (mark: ReadMark, at: Place, count: number) => markTracker(mark, count * PAGES * WORDS_A_PAGE, layout(count)).open(at, 0);

  it('is as far through as the series is now', () => {
    const was = { pos: place(49, 0, 50).pos, progress: 0.96, line: '' };
    expect(open(was, place(49, 0, 60), 60).progress).toBeCloseTo(48 / 60);
  });

  it('keeps a mark at a chapter not out yet, with all there is read but not finished', () => {
    // A list says 48 read of 48 out: the mark waits at 49.
    const waiting = { pos: place(49, 0, 48).pos, progress: 0, line: 'Ch. 49' };
    const mark = open(waiting, place(48, PAGES - 1, 48), 48);
    expect(chapterOf(mark)).toBe(49);
    expect(mark.progress).toBe(0.9999);
  });
});

describe('a series marked finished by hand', () => {
  const at = (ch: number, page: number, count = 50) => {
    const p = place(ch, page, count);
    return { pos: p.pos, progress: p.progress, line: p.line };
  };

  it('is finished at the furthest chapter read, not where it’s open', () => {
    const mark = finishedMark(at(40, 3), at(5, 2), true);
    expect(mark).toMatchObject({ progress: 1, line: 'Ch. 40' });
    expect(chapterOf(mark)).toBe(40);
  });

  it('holds on a device that had read further, until it’s read on', () => {
    const mark = finishedMark(at(40, 3), at(40, 3), true);
    expect(laterMark(at(42, 0), mark, true)).toBe(mark);
    const t = markTracker(mark, 50 * PAGES * WORDS_A_PAGE, layout(50));
    t.step(place(40, PAGES - 1, 50), 0);
    expect(t.step(place(41, 0, 50), 8000)).toMatchObject({ n: 1, line: 'Ch. 41' });
  });

  it('of a book stays where it’s open, in the same reading', () => {
    const line = { pos: { section: 4, block: 2, offset: 0 }, progress: 0.4, line: 'here' };
    expect(finishedMark({ ...line, line: 'mark' }, line, false)).toEqual({ ...line, line: 'mark', progress: 1 });
    expect(finishedMark({ ...line, n: 2 }, line, false)).toEqual({ ...line, progress: 1, n: 2 });
  });
});

describe('where a mark is, by the book as it’s open', () => {
  const manga = (progressAt?: (block: number) => number) => ({ kind: 'manga', progressAt }) as unknown as LoadedBook;

  it('goes by the chapters open now, as more of them open', () => {
    let book = manga(() => 0.5);
    const series = seriesLayout(() => book)!;
    expect(series.progressAt(1000)).toBe(0.5);
    book = manga(() => 0.25);
    expect(series.progressAt(1000)).toBe(0.25);
  });

  it('is only for a series from a catalogue', () => {
    expect(seriesLayout(() => manga())).toBeUndefined();
    expect(seriesLayout(() => ({ kind: 'flow' }) as unknown as LoadedBook)).toBeUndefined();
  });
});

describe('a series’ mark and where the reader goes', () => {
  it('stays behind a jump ahead until three screens are read on from there', () => {
    const d = device();
    d.read([1, 0], [5, 0], 60);
    expect(chapterOf(d.read([30, 0], [30, 5], 60))).toBe(5);
    expect(chapterOf(d.read([30, 0], [30, 10], 60))).toBe(30);
  });

  it('stays put while an earlier chapter is looked at, then goes on past it', () => {
    const d = device();
    d.read([1, 0], [20, 5], 60);
    expect(chapterOf(d.read([18, 0], [19, 10], 60))).toBe(20);
    expect(chapterOf(d.read([20, 5], [21, 0], 60))).toBe(21);
  });

  it('starts a new reading when a finished series is read again, however many chapters came since', () => {
    const d = device();
    d.read([1, 0], [10, PAGES - 1], 10);
    const mark = d.read([2, 0], [3, 0], 15);
    expect(chapterOf(mark)).toBe(3);
    expect(mark.n).toBe(1);
  });

  it('goes on in a copy with fewer chapters too', () => {
    const d = device();
    d.read([1, 0], [20, 5], 60);
    expect(chapterOf(d.read([20, 5], [23, 0], 30))).toBe(23);
  });
});

describe('how far past the mark a page is', () => {
  const words = 60 * PAGES * WORDS_A_PAGE;
  const mark: ReadMark = { ...place(49, 10, 50), line: '' };

  it('goes by the chapters between, whatever share of the series the mark was', () => {
    const tracker = markTracker(mark, words, layout(60));
    expect(tracker.ahead(place(55, 10, 60).progress)).toBeCloseTo(6 * PAGES * WORDS_A_PAGE);
    expect(tracker.ahead(place(40, 0, 60).progress)).toBe(0);
    // Without its chapters it looks like the page is behind the mark.
    expect(markTracker(mark, words).ahead(place(55, 10, 60).progress)).toBe(0);
  });

  it('is nothing once it’s finished, or with no mark yet', () => {
    expect(markTracker({ ...mark, progress: 1 }, words, layout(60)).ahead(1)).toBe(0);
    expect(markTracker(undefined, words, layout(60)).ahead(0.5)).toBe(0);
  });

  it('of a book goes by how far through each is', () => {
    const at = { pos: { section: 0, block: 0, offset: 0 }, progress: 0.25, line: '' };
    expect(markTracker(at, 1000).ahead(0.5)).toBe(250);
  });
});

describe('the later of two marks', () => {
  const at = (ch: number, page: number, progress: number, over: Partial<ReadMark> = {}): ReadMark => ({
    pos: { section: 0, block: (placeKey(ch) + 1) * PLACE_PER + page, offset: 0 }, progress, line: '', ...over,
  });
  const extra = (chapters: number | undefined, progress: number): ReadMark => ({
    pos: { section: 90, block: 0, offset: 0 }, progress, line: '', ...(chapters === undefined ? {} : { chapters }),
  });
  /** `b` is later than `a`, whichever is asked about first. */
  const later = (a: ReadMark, b: ReadMark, series = true) => {
    expect(laterMark(a, b, series)).toBe(b);
    expect(laterMark(b, a, series)).toBe(b);
  };

  it('is a later reading, then a later chapter, then a later page, then further through', () => {
    later(at(50, 0, 0.99), at(2, 0, 0.1, { n: 1 }));
    later(at(49, 10, 0.98), at(55, 5, 0.9));
    later(at(49, 10, 0.98), at(49, 11, 0.81));
    later(at(49, 10, 0.81), at(49, 10, 0.98));
    later(at(10, 19, 0.9), at(10.5, 0, 0.5));
  });

  it('counts a finished one as the end of its chapter', () => {
    later(at(10, 19, 0.95), at(10, 3, 1));
    later(at(10, 3, 1), at(11, 0, 0.9));
    later(at(9, 19, 1), at(10, 0, 0.9));
  });

  it('puts an extra with no number after the numbered chapters it says were read before it', () => {
    later(at(12, 19, 0.98), extra(12, 0.9));
    later(at(12.5, 3, 0.98), extra(12, 0.9));
    later(extra(12, 0.99), at(13, 0, 0.6));
    later(extra(12, 1), at(13, 0, 0.6));
    later(extra(12, 0.9), extra(12, 0.95));
  });

  it('goes by how far through when a place says nothing of its chapter', () => {
    later(extra(undefined, 0.5), at(3, 0, 0.6));
    later(at(3, 0, 0.6), extra(undefined, 0.7));
  });

  it('of a book goes by how far through alone, however its paragraphs are numbered', () => {
    const line = (section: number, block: number, progress: number): ReadMark => ({ pos: { section, block, offset: 0 }, progress, line: '' });
    later(line(0, 5200, 0.3), line(2, 1100, 0.6), false);
    later(line(0, 5200, 0.3), line(2, 40, 0.6), false);
  });
});
