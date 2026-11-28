import { countWords } from '../../frontend/src/lib/format.ts';
import { hasText, type Format } from './lib.ts';

/*
 * The passages a book's language is told by (server/src/jobs/langs.ts): a few sentences from the
 * start of its real story, past the first pages (a title page, a copyright, a contents list), and
 * from a few places at random further in. Only these go to the model, never the book.
 */

/** About two pages of words, skipped first: what comes before the story often isn't in its language. */
export const SKIP_WORDS = 600;
/** About how many words each passage has. */
export const PASSAGE_WORDS = 60;
/** Places taken at random after the start. */
export const PLACES = 3;
/** The share of the book they're taken from: past the start, short of the back matter. */
const MIDDLE = { from: 0.25, to: 0.85 };

/** A run of paragraphs from `at`, about PASSAGE_WORDS long, cut at the word. */
function passageFrom(paragraphs: string[], at: number): string {
  const words: string[] = [];
  for (let i = at; i < paragraphs.length && words.length < PASSAGE_WORDS; i++) {
    for (const w of paragraphs[i].split(/\s+/)) {
      if (w) words.push(w);
    }
  }
  return words.slice(0, PASSAGE_WORDS).join(' ');
}

/** The paragraph a count of words falls in. */
function paragraphAt(counts: number[], word: number): number {
  let seen = 0;
  for (let i = 0; i < counts.length; i++) {
    seen += counts[i];
    if (seen > word) return i;
  }
  return counts.length - 1;
}

/**
 * The passages from a book's paragraphs, in reading order: its start, past SKIP_WORDS (or a fifth
 * of a short book), then PLACES from its middle. Empty for a book with no words.
 */
export function passages(paragraphs: string[], random: () => number = Math.random): string[] {
  const kept = paragraphs.filter(hasText);
  const counts = kept.map(countWords);
  const total = counts.reduce((n, c) => n + c, 0);
  if (total === 0) return [];
  const skip = Math.min(SKIP_WORDS, Math.floor(total / 5));
  const starts = [paragraphAt(counts, skip)];
  for (let i = 0; i < PLACES; i++) {
    const share = MIDDLE.from + random() * (MIDDLE.to - MIDDLE.from);
    starts.push(paragraphAt(counts, Math.floor(total * share)));
  }
  const unique = [...new Set(starts)].sort((a, b) => a - b);
  return unique.map((at) => passageFrom(kept, at)).filter((p) => p.length > 0);
}

/** A book file's paragraphs, headings left out, parsed as the reader parses it (extract.ts). */
export async function paragraphsOf(bytes: Uint8Array, format: Format): Promise<string[]> {
  const { heading, parse } = await import('./extract.ts');
  const parsed = await parse(bytes, format, '');
  const out: string[] = [];
  for (const section of parsed.sections) {
    for (const block of section.blocks) {
      if (!heading(block.tag)) out.push(block.text);
    }
  }
  return out;
}
