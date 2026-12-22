import { isLater, laterMark, placeInSeries } from '@breader/shared/marks';
import type { LoadedBook, Position, ReadMark, ReadState, RemoteChapter } from './types';

export { laterMark };

/** Faster than this, in words a minute, pages are being passed, not read. */
const PACE = 1200;
/** A screen with fewer words is a title page or a picture, too little to measure the others by. */
const MIN_SCREEN = 150;

/** A place the reader has come to, and about how many words fit on the screen there. */
export interface Place {
  pos: Position;
  progress: number;
  line: string;
  /** In a manga's chapter with no number: the numbered chapters before it (withChaptersRead). */
  chapters?: number;
  screen: number;
}

/** A place the mark is moved to by the reader's word. */
export type MarkPlace = Omit<Place, 'screen'>;

/** How a series read from a catalogue is laid out as it's open: chapters are added to it, and a copy may have more or fewer. */
export interface SeriesLayout {
  /** How far through it a place is now, by its block (its chapter and page in it). */
  progressAt(block: number): number;
}

export const screenWords = (screen: number) => Math.max(MIN_SCREEN, screen);

/** A manga series' layout by the book as it's open (more chapters open as it's read); none for a book, or a manga's own file. */
export function seriesLayout(book: () => LoadedBook): SeriesLayout | undefined {
  const progressIn = () => {
    const now = book();
    if (now.kind !== 'manga') return undefined;
    return now.progressAt;
  };
  if (!progressIn()) return undefined;
  return { progressAt: (block) => progressIn()?.(block) ?? 0 };
}

/** The chapters read by the time chapter i is reached when it has no number: up to the last numbered one before it. */
export function numberedBefore(chapters: Array<Pick<RemoteChapter, 'number'>>, i: number): number {
  for (let j = i - 1; j >= 0; j -= 1) {
    const n = chapters[j].number;
    if (n !== null) return Math.max(0, Math.floor(n));
  }
  return 0;
}

/** A place in a manga's chapter with no number says the numbered chapters before it, for its order and the lists. */
export function withChaptersRead(place: MarkPlace, book: LoadedBook): MarkPlace {
  const plain: MarkPlace = { ...place };
  delete plain.chapters;
  if (book.kind !== 'manga' || !book.readBefore) return plain;
  const chapters = book.readBefore(place.pos);
  if (chapters === undefined) return plain;
  return { ...plain, chapters };
}

const samePos = (a: Position, b: Position) => a.section === b.section && a.block === b.block && a.offset === b.offset;

/**
 * Whether a book opens right at its mark, not finished: the reader is at the mark then, however
 * far through it was thought to be (a list brought in guesses it; a series' chapters change).
 */
export function opensAtMark(read: ReadState | undefined): boolean {
  if (!read?.pos) return false;
  const mark = read.mark ?? read;
  if (mark.progress >= 1) return false;
  return !mark.pos || samePos(read.pos, mark.pos);
}

/**
 * The mark of a book its reader marks finished, from its mark and the place it's open at. A series'
 * says the chapter it was read to, for the lists, and is a later reading, so it holds on every
 * device, whatever chapter another had it at.
 */
export function finishedMark(mark: ReadMark | undefined, at: MarkPlace, series: boolean): ReadMark {
  const n = mark?.n ?? 0;
  if (series) {
    const furthest = laterMark(mark, { ...at, n }, true) ?? at;
    return { ...furthest, progress: 1, n: n + 1 };
  }
  const done: ReadMark = { ...at, progress: 1, line: mark?.line ?? at.line };
  if (n > 0) done.n = n;
  return done;
}

/** All there is of a series read, but for a chapter the mark waits at: not finished. */
const NEARLY = 0.9999;

/**
 * Follows the reader through a book and keeps the mark: how far they've really read. Pages turned
 * no faster than anyone reads carry it on from where it is. A jump ahead (the contents, the
 * scrubber, pages flicked past) leaves it behind, unless the reader stays and reads three screens
 * on from there. Looking back, or going back to read a part again, never moves it back; reading on
 * past it from there carries it on. A finished book read again from well before its end starts a
 * new reading. `series`: a manga series' layout, whose mark goes by its chapters (shared marks.ts),
 * so it goes on past where the series ended before.
 */
export function markTracker(start: ReadMark | undefined, words: number, series?: SeriesLayout) {
  const total = Math.max(1, words);
  let mark = start;
  let last: { at: number; t: number } | null = null;
  /** Words the time since the last move would let anyone read, up to a couple of screens. */
  let bank = 0;
  /** The stretch being read without a jump: where it began, and the words read in it. */
  let run = { from: 0, read: 0 };

  /** The reader is at `at` words in, as of `t`, with nothing read yet in this stretch. */
  const settle = (at: number, t: number) => {
    last = { at, t };
    bank = 0;
    run = { from: at, read: 0 };
  };

  /** A place as a mark, in the reading `n`. */
  const markOf = (p: MarkPlace, n: number): ReadMark => {
    const here: ReadMark = { pos: p.pos, progress: p.progress, line: p.line };
    if (n > 0) here.n = n;
    if (p.chapters !== undefined) here.chapters = p.chapters;
    return here;
  };

  const later = (a: ReadMark, b: ReadMark) => isLater(a, b, series !== undefined);

  /** How many words in a mark is, in the book as it's open: a series' by its chapter, when it says one. */
  const wordsTo = (m: ReadMark) => {
    if (series) {
      const block = placeInSeries(m);
      if (block !== null) return series.progressAt(block) * total;
    }
    return m.progress * total;
  };

  /**
   * Whether the mark stood still while its series grew: at least as far through it then as the
   * reader is now, in an earlier chapter than theirs. What's between was read.
   */
  const outgrown = (m: ReadMark, here: ReadMark) => series !== undefined && m.progress >= here.progress && later(here, m);

  return {
    get: () => mark,
    /** Words from the mark to a place this far through the book; none to one before it, or once it's finished. */
    ahead(progress: number): number {
      if (!mark || mark.progress >= 1) return 0;
      return Math.max(0, progress * total - wordsTo(mark));
    },
    /** The mark from another device: the later one is kept, and the next place is where the book opens. */
    follow(other: ReadMark | undefined) {
      mark = laterMark(mark, other, series !== undefined);
      last = null;
    },
    /**
     * The book opened at its mark: the place it opened at is the mark, as far through as the book
     * is now. A series' mark in a chapter not out yet stays there, with all there is read.
     */
    open(p: MarkPlace, t = Date.now()): ReadMark {
      const here = markOf(p, mark?.n ?? 0);
      if (series && mark && later(mark, here)) mark = { ...mark, progress: Math.min(NEARLY, p.progress) };
      else mark = here;
      settle(p.progress * total, t);
      return mark;
    },
    /** The reader says they've read up to here: the mark comes here, back or on, and reading on carries it. */
    set(p: MarkPlace, t = Date.now()): ReadMark {
      mark = markOf(p, mark?.n ?? 0);
      settle(p.progress * total, t);
      return mark;
    },
    /** The reader starts a new reading from here: the mark goes back, and being a later reading, stays back on every device. */
    restart(p: MarkPlace, t = Date.now()): ReadMark {
      mark = markOf(p, (mark?.n ?? 0) + 1);
      settle(p.progress * total, t);
      return mark;
    },
    /**
     * The reader is somewhere new. Returns the mark, moved or not. `picked`: the book opened at a
     * place the reader chose (a chapter from a list), not where they left it.
     */
    step(p: Place, t = Date.now(), picked = false): ReadMark {
      const here = markOf(p, mark?.n ?? 0);
      const screen = screenWords(p.screen);
      const cap = screen * 2 + 50;
      const at = p.progress * total;
      if (!mark) mark = here;
      const markAt = wordsTo(mark);
      if (!last) {
        // Where the book opens was being read when it closed.
        settle(at, t);
        const readFromMark = !picked && outgrown(mark, here);
        if (readFromMark) run.from = markAt;
        // It opens on its last words, and was read to them: the mark was on that screen, or stood still.
        const markOnScreen = mark.progress < 1 && total - markAt <= screen * 2;
        if (p.progress >= 1 && (markOnScreen || readFromMark)) mark = here;
        return mark;
      }
      bank = Math.min(cap, bank + ((t - last.t) * PACE) / 60_000);
      const d = at - last.at;
      const reading = d > 0 && d <= bank;
      if (reading) {
        bank -= d;
        run.read += d;
      } else if (d < 0 && -d <= screen * 2) {
        // A look back: still the same stretch.
      } else if (d !== 0) {
        run = { from: at, read: 0 };
      }
      last = { at, t };

      const fromMark = run.from <= markAt + screen;
      const settledIn = run.read >= screen * 3;
      if (reading && later(here, mark) && (fromMark || settledIn)) {
        mark = here;
      } else if (mark.progress >= 1 && settledIn && run.from < markAt - screen * 10) {
        mark = markOf(p, (mark.n ?? 0) + 1);
      }
      return mark;
    },
  };
}
