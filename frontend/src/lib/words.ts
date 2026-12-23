/*
 * What a word is, in every language read aloud. Most put a space between words. Japanese (and
 * Chinese) puts none, so its letters are counted instead: about two to a word.
 */

/** What a word is made of: letters, digits, and the marks on them (Hindi's and Arabic's vowels). */
export const IN_WORD = /[\p{L}\p{N}\p{M}]/u;

/** What joins two parts of a word: an apostrophe or a hyphen, and Hindi's joiners. */
export const JOINS = /['\u2019-]|\u200c|\u200d/;

/** A letter written with no spaces between words: Chinese characters and Japan's kana. */
export const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/u;
const UNSPACED_ALL = new RegExp(UNSPACED.source, 'gu');

/** About how many of those letters say one word. */
const LETTERS_A_WORD = 2;

/** Runs of letters and digits, in words with spaces between. */
const RUNS = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;

/** A text's letters written with no spaces, as the words they come to, and the rest of it without them. */
export function unspacedIn(text: string): { words: number; rest: string } {
  const letters = text.match(UNSPACED_ALL)?.length ?? 0;
  if (letters === 0) return { words: 0, rest: text };
  return { words: Math.ceil(letters / LETTERS_A_WORD), rest: text.replace(UNSPACED_ALL, ' ') };
}

/** How many words `text` has, as a voice says them: runs of letters and digits. */
export function wordsIn(text: string): number {
  const { words, rest } = unspacedIn(text);
  return words + (rest.match(RUNS)?.length ?? 0);
}

/** A text's first `most` words, one space between: cut part way through a stretch with no spaces. */
export function firstWords(text: string, most: number): string {
  const kept: string[] = [];
  let left = most;
  for (const part of text.split(/\s+/)) {
    if (left <= 0) break;
    if (!part) continue;
    const words = unspacedIn(part).words || 1;
    if (words > left) {
      kept.push([...part].slice(0, left * LETTERS_A_WORD).join(''));
      break;
    }
    kept.push(part);
    left -= words;
  }
  return kept.join(' ');
}

let japanese: Intl.Segmenter | null = null;

/**
 * Where a word starts right after another in text with no spaces between them, as the browser cuts
 * it; every letter where it can't. None in text with spaces.
 */
export function wordStarts(text: string): Set<number> {
  const starts = new Set<number>();
  if (!UNSPACED.test(text)) return starts;
  if (typeof Intl === 'undefined' || !('Segmenter' in Intl)) {
    for (let i = 0; i < text.length; i++) {
      if (UNSPACED.test(text[i])) starts.add(i);
    }
    return starts;
  }
  japanese ??= new Intl.Segmenter('ja', { granularity: 'word' });
  for (const part of japanese.segment(text)) starts.add(part.index);
  return starts;
}

/** The word at `at` in a run of letters, as [start, end): all of it, or in Japanese the one of its words that's there. */
export function wordAround(run: string, at: number): [number, number] {
  let from = 0;
  for (const start of wordStarts(run)) {
    if (start > at) return [from, start];
    from = start;
  }
  return [from, run.length];
}
