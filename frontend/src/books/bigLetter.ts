import type { FlowBook } from './types';

/** The first paragraph under a heading, where it starts with a number: "1. In the beginning". */
const NUMBERED = /(<\/h[12]>\s*<p\b[^>]*)(>(?:\s|<(?!\/p)[^>]*>)*["“‘'(]?\d)/g;
/** And where it starts with a word that has its reading over it (furigana.ts). */
const READ_OVER = /(<\/h[12]>\s*<p\b[^>]*)(>\s*[「『（]?<ruby\b)/g;

/**
 * A chapter's first letter is drawn big (reader.css), but not a number's first digit, nor a letter
 * under its reading: those paragraphs are marked to stay as the rest are.
 */
export function plainNumbers(book: FlowBook) {
  for (const section of book.sections) {
    section.html = section.html.replace(NUMBERED, '$1 data-plain=""$2').replace(READ_OVER, '$1 data-plain=""$2');
  }
}
