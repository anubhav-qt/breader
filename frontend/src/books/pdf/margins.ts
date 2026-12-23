import type { Box, Word } from './page';

/*
 * What stands beside a page's lines and isn't what it seems: the dots of a list that are drawn as
 * little shapes, not letters, and the numbers down the margin that count the lines.
 */

const heightOf = (box: Box) => box.y1 - box.y0;
const widthOf = (box: Box) => box.x1 - box.x0;

/** Words at one height, from the left. */
type Row = Word[];

/** A page's words by their heights. */
function rowsOf(words: Word[]): Row[] {
  const rows: Row[] = [];
  for (const word of [...words].sort((a, b) => a.y - b.y)) {
    const row = rows[rows.length - 1];
    if (row && word.y - row[0].y < row[0].size * 0.4) row.push(word);
    else rows.push([word]);
  }
  for (const row of rows) row.sort((a, b) => a.x0 - b.x0);
  return rows;
}

/* Drawn dots */

/** The letter a drawn dot is read as. */
const DOT = '•';
/** More shapes than this are a drawing's or a map's, and none of them a list's dots. */
const MOST_SHAPES = 500;
/** A list has this many dots at least: one alone is a flourish. */
const FEWEST_DOTS = 2;

/** Whether a shape is a list's dot before this word: small, as wide as it's tall, and beside its small letters. */
function isDotBefore(shape: Box, word: Word): boolean {
  const height = heightOf(shape);
  if (height < word.size * 0.15 || height > word.size * 0.75) return false;
  if (Math.abs(widthOf(shape) - height) > height * 0.35) return false;
  const middle = (shape.y0 + shape.y1) / 2;
  if (middle > word.y || middle < word.y - word.size * 0.75) return false;
  const gap = word.x0 - shape.x1;
  return gap > word.size * 0.15 && gap < word.size * 3;
}

/** A page's words with the drawn dots of its lists as words of their own. */
export function withDrawnDots(words: Word[], shapes: Box[]): Word[] {
  if (!shapes.length || shapes.length > MOST_SHAPES) return words;
  const dots = new Map<Word, Box>();
  for (const [first] of rowsOf(words)) {
    const dot = shapes.find((shape) => isDotBefore(shape, first));
    if (dot) dots.set(first, dot);
  }
  const inLine = (dot: Box) => [...dots.values()].filter((other) => Math.abs(other.x0 - dot.x0) < 1).length >= FEWEST_DOTS;
  return words.flatMap((word) => {
    const dot = dots.get(word);
    if (!dot || !inLine(dot)) return [word];
    return [{ ...word, text: DOT, x0: dot.x0, x1: dot.x1, bold: false, italic: false, mono: false, math: false, glued: false }, word];
  });
}

/* Line numbers */

/** Lines that have to be counted for the numbers beside them to be line numbers. */
const FEWEST_NUMBERS = 4;

/** Whether a line starts with a number that stands apart from its words, or alone: "0 passengers" is all words. */
function startsApart([first, next]: Row): boolean {
  if (!/^\d{1,4}$/.test(first.text)) return false;
  return !next || next.x0 - first.x1 > first.size * 0.8;
}

/** Whether numbers count on by the same step each time: 1, 2, 3, or 5, 10, 15. */
function countsOn(numbers: number[]): boolean {
  const step = numbers[1] - numbers[0];
  if (step < 1) return false;
  return numbers.every((n, i) => i === 0 || n - numbers[i - 1] === step);
}

/**
 * A page's words without the numbers that count its lines. A numbered list's stay: each of its
 * entries starts a sentence, while the lines of a counted text run on from one to the next.
 */
export function withoutLineNumbers(words: Word[]): Word[] {
  const starting = rowsOf(words).filter(startsApart);
  if (starting.length < FEWEST_NUMBERS) return words;
  const [[model]] = starting;
  const inMargin = starting.filter(([first]) => Math.abs(first.x0 - model.x0) < 1 || Math.abs(first.x1 - model.x1) < 1);
  if (inMargin.length < FEWEST_NUMBERS || !countsOn(inMargin.map(([first]) => Number(first.text)))) return words;

  const worded = inMargin.filter((row) => row.length > 1);
  const runningOn = worded.filter(([, next]) => /^\p{Ll}/u.test(next.text));
  if (runningOn.length < worded.length * 0.4) return words;
  const numbers = new Set(inMargin.map(([first]) => first));
  return words.filter((word) => !numbers.has(word));
}
