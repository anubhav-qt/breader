import type { LoadedBook, Position, ReadMark, ReadState, RemoteChapter } from './types';

/** Faster than this, in words a minute, pages are being passed, not read. */
const PACE = 1200;
/** A screen with fewer words is a title page or a picture, too little to measure the others by. */
const MIN_SCREEN = 150;

/** A place the reader has come to, and about how many words fit on the screen there. */
export interface Place {
  pos: Position;
  progress: number;
  line: string;
  screen: number;
}

export const screenWords = (screen: number) => Math.max(MIN_SCREEN, screen);

/** The later of two marks: a new reading of the book, or further into the same one. */
export function laterMark(a: ReadMark | undefined, b: ReadMark | undefined): ReadMark | undefined {
  if (!a || !b) return a ?? b;
  const na = a.n ?? 0;
  const nb = b.n ?? 0;
  if (na !== nb) return na > nb ? a : b;
  return b.progress > a.progress ? b : a;
}

/** The chapters read by the time chapter i is reached when it has no number: up to the last numbered one before it. */
export function numberedBefore(chapters: Array<Pick<RemoteChapter, 'number'>>, i: number): number {
  for (let j = i - 1; j >= 0; j -= 1) {
    const n = chapters[j].number;
    if (n !== null) return Math.max(0, Math.floor(n));
  }
  return 0;
}

/** A manga's mark in a chapter with no number says the numbered chapters read before it, for the lists. */
export function withChaptersRead(mark: ReadMark, book: LoadedBook): ReadMark {
  const plain: ReadMark = { ...mark };
  delete plain.chapters;
  if (book.kind !== 'manga' || !book.readBefore) return plain;
  const chapters = book.readBefore(mark.pos);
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
 * Follows the reader through a book and keeps the mark: how far they've really read. Pages turned
 * no faster than anyone reads carry it on from where it is. A jump ahead (the contents, the
 * scrubber, pages flicked past) leaves it behind, unless the reader stays and reads three screens
 * on from there. Looking back, or going back to read a part again, never moves it back; reading on
 * past it from there carries it on. A finished book read again from well before its end starts a
 * new reading.
 */
export function markTracker(start: ReadMark | undefined, words: number) {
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

  return {
    get: () => mark,
    /** The mark from another device: the later one is kept, and the next place is where the book opens. */
    follow(other: ReadMark | undefined) {
      mark = laterMark(mark, other);
      last = null;
    },
    /** The reader says they've read up to here: the mark comes here, back or on, and reading on carries it. */
    set(p: Omit<Place, 'screen'>, t = Date.now()): ReadMark {
      mark = { pos: p.pos, progress: p.progress, line: p.line, ...(mark?.n ? { n: mark.n } : {}) };
      settle(p.progress * total, t);
      return mark;
    },
    /** The reader starts a new reading from here: the mark goes back, and being a later reading, stays back on every device. */
    restart(p: Omit<Place, 'screen'>, t = Date.now()): ReadMark {
      mark = { pos: p.pos, progress: p.progress, line: p.line, n: (mark?.n ?? 0) + 1 };
      settle(p.progress * total, t);
      return mark;
    },
    /** The reader is somewhere new. Returns the mark, moved or not. */
    step(p: Place, t = Date.now()): ReadMark {
      const here: ReadMark = { pos: p.pos, progress: p.progress, line: p.line, ...(mark?.n ? { n: mark.n } : {}) };
      const screen = screenWords(p.screen);
      const cap = screen * 2 + 50;
      const at = p.progress * total;
      if (!mark) mark = here;
      if (!last) {
        // Where the book opens was being read when it closed.
        last = { at, t };
        bank = 0;
        run = { from: at, read: 0 };
        // It opens on its last words, and the mark was on that screen: it was read to the end.
        if (p.progress >= 1 && mark.progress < 1 && total - mark.progress * total <= screen * 2) mark = here;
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

      const markAt = mark.progress * total;
      if (mark.progress >= 1) {
        if (run.read >= screen * 3 && run.from < markAt - screen * 10) mark = { ...here, n: (mark.n ?? 0) + 1 };
      } else if (reading && at > markAt && (run.from <= markAt + screen || run.read >= screen * 3)) {
        mark = here;
      }
      return mark;
    },
  };
}
