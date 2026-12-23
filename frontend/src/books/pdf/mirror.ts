import { lastWhere } from './last';
import type { Letter } from './page';

/*
 * Pages in Hebrew, Arabic and the like. Their letters are taken as in a mirror, so a line that's read
 * right to left runs left to right, as every other page's does. What was left to right in it, names
 * in Latin letters and numbers, is then turned back round.
 */

const LEFTWARD = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

/** Whether most of a page is read right to left. */
export const runsLeftward = (letters: Letter[]) => letters.filter((l) => LEFTWARD.test(l.text)).length > letters.length * 0.4;

const isAccent = (letter: Letter) => /^\p{M}+$/u.test(letter.text);

/** A mirrored line's letters in order, each with its own accents. */
function inOrder(line: Letter[]): Letter[] {
  const letters = line.filter((l) => !isAccent(l));
  if (!letters.length) return [];
  // Drawn from the page's left, which is the mirror's right, an accent comes before its letter.
  const fromItsEnd = letters[0].x > letters[letters.length - 1].x;
  const asRead = fromItsEnd ? [...line].reverse() : line;
  let letter: Letter | null = null;
  for (const next of asRead) {
    if (!isAccent(next)) letter = next;
    else if (letter) letter.text = (letter.text + next.text).normalize();
  }
  return letters.sort((a, b) => a.x - b.x);
}

/** Letters Arabic doesn't have, which a font may give for those of its own that look the same inside a word: Persian's yeh and Urdu's heh. */
const LOOKALIKE: Record<string, string> = { '\u06cc': '\u064a', '\u06be': '\u0647' };
/** Letters that Arabic has and Persian and Urdu don't: its own yeh, and the teh at a word's end. */
const ARABIC_ALONE = /[\u064a\u0629]/;

/** A page's letters as in a mirror, each line's in order. */
export function mirrorLetters(letters: Letter[], width: number): Letter[] {
  const isArabic = letters.some((l) => ARABIC_ALONE.test(l.text));
  const lines: Letter[][] = [];
  for (const letter of letters) {
    const turned = { ...letter, x: width - letter.x - letter.width };
    if (isArabic) turned.text = LOOKALIKE[letter.text] ?? letter.text;
    const line = lastWhere(lines, (l) => Math.abs(l[0].y - turned.y) < turned.size * 0.4);
    if (line) line.push(turned);
    else lines.push([turned]);
  }
  return lines.flatMap(inOrder);
}

/** What a letter is to the direction of its line: R for right to left, L for left to right, N for a number, else itself. */
function signOf(letter: Letter): string {
  if (LEFTWARD.test(letter.text)) return 'R';
  if (/\p{L}/u.test(letter.text)) return 'L';
  if (/\p{Nd}/u.test(letter.text)) return 'N';
  if (letter.space) return ' ';
  return letter.text.length === 1 ? letter.text : '_';
}

/**
 * What runs left to right in a mirrored line, by its letters' signs: from a name to a name with no
 * Hebrew between them, and a number after it; the stop that ends it, which the mirror puts first;
 * or a number alone.
 */
const RIGHTWARD = /(?:(?<=^| )[.,:;!?]+)?(?:[LN][^R]*L|L)|N(?:[.,:/-]?N)*/g;

/** A bracket seen in a mirror faces the other way. */
const FACING: Record<string, string> = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '«': '»', '»': '«', '‹': '›', '›': '‹' };

const countOf = (signs: string, sign: string) => signs.split(sign).length - 1;

/** A stretch of letters turned round where it stands, to be read from its other end. */
function turnedRound(letters: Letter[]): Letter[] {
  const last = letters[letters.length - 1];
  const ends = letters[0].x + last.x + last.width;
  return letters.map((letter) => ({ ...letter, x: ends - letter.x - letter.width })).reverse();
}

/** A mirrored line's letters with the names and numbers in it turned back round, and its brackets facing the right way. */
export function rightwardTurned(letters: Letter[]): Letter[] {
  const signs = letters.map(signOf).join('');
  const out: Letter[] = [];
  const addLeftward = (from: number, to: number) => {
    for (const letter of letters.slice(from, to)) out.push({ ...letter, text: FACING[letter.text] ?? letter.text });
  };
  let done = 0;
  for (const run of signs.matchAll(RIGHTWARD)) {
    let from = run.index;
    // "Clock (Model B)" ends with its bracket, which the mirror puts first.
    const opened = countOf(run[0], '(') > countOf(run[0], ')');
    if (opened && from > done && signs[from - 1] === ')') from--;
    const to = run.index + run[0].length;
    addLeftward(done, from);
    out.push(...turnedRound(letters.slice(from, to)));
    done = to;
  }
  addLeftward(done, letters.length);
  return out;
}
