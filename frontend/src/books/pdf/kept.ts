import type { LoadedBook, ReadMark, ReadState } from '../types';
import { fromPage, progressAt, toPage, type Places } from './places';

/*
 * A PDF's places are kept by its pages (places.ts), and read by its chapters. The reader is given
 * them by chapter as its book opens, and what it saves goes back by page.
 */

const placesOf = (book: LoadedBook): Places | null => (book.kind === 'flow' && book.pdf ? book.pdf.places : null);

/** How far through the book is told again from the place: kept by an older app, it's by pages, not words. */
function opened<T extends Pick<ReadMark, 'pos' | 'progress'>>(places: Places, read: T): T {
  const pos = fromPage(places, read.pos);
  if (read.progress >= 1) return { ...read, pos };
  return { ...read, pos, progress: progressAt(places, pos) };
}

/** What's kept of a book, by the chapters it has as it's open. */
export function asOpen(book: LoadedBook, read: ReadState | undefined): ReadState | undefined {
  const places = placesOf(book);
  if (!places || !read) return read;
  let out = read;
  if (read.pos) out = opened(places, { ...read, pos: read.pos });
  if (read.mark?.pos) out = { ...out, mark: opened(places, read.mark) };
  return out;
}

/** What the reader saves, as it's kept. */
export function asKept(book: LoadedBook, read: ReadState): ReadState {
  const places = placesOf(book);
  if (!places) return read;
  const out = { ...read };
  if (read.pos) out.pos = toPage(places, read.pos);
  if (read.mark?.pos) out.mark = { ...read.mark, pos: toPage(places, read.mark.pos) };
  return out;
}
