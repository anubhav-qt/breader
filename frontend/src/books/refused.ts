import type { FlowBook } from './types';

/**
 * A file that opens but can't be read here, and why, to be said after its name: “Dune.epub” is
 * locked by its shop.
 */
export class BookRefused extends Error {
  why: string;
  constructor(why: string) {
    super(`This book ${why}.`);
    this.why = why;
  }
}

/** Why a file was refused, or null when it went wrong some other way. */
export function refusedWhy(e: unknown): string | null {
  if (e instanceof BookRefused) return e.why;
  return null;
}

const PICTURE = /<(img|svg|image|video|audio)\b/i;

/** Refuses a book with neither a word nor a picture in any of its chapters. */
export function refuseBlank(book: FlowBook) {
  const shows = (html: string) => PICTURE.test(html) || /\S/.test(html.replace(/<[^>]*>|&nbsp;/g, ' '));
  if (book.sections.some((s) => shows(s.html))) return;
  throw new BookRefused('has no text');
}
