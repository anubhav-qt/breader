import { honorificsIn } from '@breader/shared/honorifics';
import { IN_WORD, JOINS, wordAround } from '../../../lib/words';

/*
 * Which word of a text a tap is on (chrome/SayAs.tsx), by the letter under it. A name and the ending
 * after it ("Ayanokoji-san") are two, so each can be said its own way.
 */

/** Where a stretch of a text starts, and where it ends. */
export type Span = [start: number, end: number];

/** The hyphens that look like the plain one join a word as it does. */
const LOOK_ALIKES = /[\u2010\u2011]/;
/** A letter or digit starts a word; a mark on one can only end it. */
const STARTS = /[\p{L}\p{N}]/u;
const inWord = (c: string) => IN_WORD.test(c) || JOINS.test(c) || LOOK_ALIKES.test(c);

/** The letters around `at` with no space among them, apostrophes and hyphens only inside. */
export function runAt(text: string, at: number): Span | null {
  let start = at;
  let end = at;
  while (start > 0 && inWord(text[start - 1])) start--;
  while (end < text.length && inWord(text[end])) end++;
  while (start < end && !STARTS.test(text[start])) start++;
  while (end > start && !IN_WORD.test(text[end - 1])) end--;
  return start === end ? null : [start, end];
}

/** The ending of a name, with its hyphen, that `at` is in or just past. */
export function endingAt(text: string, at: number): Span | null {
  let found: Span | null = null;
  for (const m of text.matchAll(honorificsIn())) {
    const end = m.index + m[0].length;
    if (m.index <= at && at <= end) found = [m.index, end];
  }
  return found;
}

/** The word of a run that `at` is on: the name, its ending, or in Japanese the one of its words that's there. */
export function wordWithin(text: string, [from, to]: Span, at: number): Span {
  const run = text.slice(from, to);
  let ending: Span | null = null;
  for (const m of run.matchAll(honorificsIn())) {
    const start = from + m.index;
    if (at < start) return ending ?? [from, start];
    // Past it too: what's left is its "'s".
    ending = [start, start + m[0].length];
  }
  if (ending) return ending;
  const [start, end] = wordAround(run, at - from);
  return [from + start, from + end];
}
