import type { FlowBook } from './types';

/** The first paragraph under a heading, where it starts with a number: "1. In the beginning". */
const NUMBERED = /(<\/h[12]>\s*<p\b[^>]*)(>(?:\s|<(?!\/p)[^>]*>)*["“‘'(]?\d)/g;

/**
 * A chapter's first letter is drawn big (reader.css), but not a number's first digit: those
 * paragraphs are marked to stay as the rest are.
 */
export function plainNumbers(book: FlowBook) {
  for (const section of book.sections) section.html = section.html.replace(NUMBERED, '$1 data-plain=""$2');
}
