/**
 * Recent's titles wrap only between words. A word wider than the line makes the whole title
 * smaller, only as much as that word needs; under FLOOR it stays at FLOOR and the word breaks.
 * It takes as many lines as the card has room for, up to MOST_LINES, and shows MOST_WORDS words at most.
 */

/** The most words a title shows; past them it ends in an ellipsis. */
export const MOST_WORDS = 5;

/** The smallest a title gets, in px, before its longest word breaks instead. */
export const FLOOR = 16;

/** The most lines a title takes. */
export const MOST_LINES = 4;

export interface Fit {
  size: number;
  breaks: boolean;
  lines: number;
}

/** Whether two fits set the title the same way. */
export function sameFit(a: Fit | null, b: Fit | null): boolean {
  if (!a || !b) return a === b;
  if (a.size !== b.size) return false;
  if (a.breaks !== b.breaks) return false;
  return a.lines === b.lines;
}

/** The lines of `lineHeight` that fit in `height`: at least 1, at most MOST_LINES. */
export function linesIn(height: number, lineHeight: number): number {
  if (lineHeight <= 0) return MOST_LINES;
  // Half a pixel spare, as heights come back rounded.
  const lines = Math.floor((height + 0.5) / lineHeight);
  if (lines < 1) return 1;
  if (lines > MOST_LINES) return MOST_LINES;
  return lines;
}

/** The title's size for a line `room` wide, its longest word `longest` wide at `base`. */
export function titleSize(base: number, room: number, longest: number): Omit<Fit, 'lines'> {
  if (room <= 0 || longest <= room) return { size: base, breaks: false };
  // Half pixels down, so the word is sure to fit.
  const size = Math.floor(((base * room) / longest) * 2) / 2;
  if (size < FLOOR) return { size: FLOOR, breaks: true };
  return { size, breaks: false };
}

/** Letters a line may end after or before, as in Chinese, Japanese and Korean, and emoji. */
const EACH = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Extended_Pictographic}';

/** Where a word may break: after a dash or slash, and around each letter of EACH. */
const BREAKS = new RegExp(`(?<=[-‐–—/${EACH}])|(?=[${EACH}])`, 'u');

/** The pieces a line may end between: words, the parts of a word after a dash or slash, CJK letters and emoji. */
export function piecesOf(title: string): string[] {
  const pieces: string[] = [];
  for (const word of title.split(/\s+/)) {
    for (const piece of word.split(BREAKS)) {
      if (piece) pieces.push(piece);
    }
  }
  return pieces;
}

/** A word that counts: one with a letter, a number or an emoji, not a lone dash or ampersand. */
const COUNTS = /[\p{L}\p{N}\p{Extended_Pictographic}]/u;

/** What a shortened title may not end on before its ellipsis. */
const LOOSE_END = /[\s,:;&\-‐–—/]+$/u;

/** Its first MOST_WORDS words and an ellipsis, or the whole title when it has no more. */
export function firstWords(title: string): string {
  const words = title.trim().split(/\s+/);
  const kept: string[] = [];
  let counted = 0;
  for (const word of words) {
    const counts = COUNTS.test(word);
    if (counts && counted === MOST_WORDS) break;
    kept.push(word);
    if (counts) counted++;
  }
  if (kept.length === words.length) return title;
  return `${kept.join(' ').replace(LOOSE_END, '')}…`;
}
