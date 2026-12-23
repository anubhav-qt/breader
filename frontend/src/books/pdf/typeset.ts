import type { Box, PageRead, Word } from './page';

/*
 * Pages set by hand, for tests: every letter is half as wide as it's tall, so where a word stands
 * and how long it is can be told by counting.
 */

type Style = Partial<Pick<Word, 'bold' | 'italic' | 'mono' | 'math'>>;

export interface SetLine extends Style {
  text: string;
  x: number;
  y: number;
  size: number;
  /** Where its last word ends, for a line that goes the whole way across. */
  to?: number;
}

export const LEFT = 50;
export const RIGHT = 350;

/** A line's words, each a space after the one before. */
export function wordsOf({ text, x, y, size, to, ...style }: SetLine): Word[] {
  let at = x;
  const words = text.split(' ').map((word): Word => {
    const x0 = at;
    const x1 = x0 + word.length * size * 0.5;
    at = x1 + size * 0.25;
    return { text: word, x0, x1, y, size, bold: false, italic: false, mono: false, math: false, glued: false, ...style };
  });
  if (to) words[words.length - 1].x1 = to;
  return words;
}

interface How extends Style {
  x?: number;
  y?: number;
  size?: number;
  leading?: number;
  right?: number;
}

/**
 * Lines one under the other. One that ends with "|" goes the whole way across, one that starts with
 * ">" is set in, and an empty one is a gap.
 */
export function set(texts: string[], { x = LEFT, y = 60, size = 10, leading = 12, right = RIGHT, ...style }: How = {}): SetLine[] {
  return texts.flatMap((marked, i) => {
    if (!marked) return [];
    const setIn = marked.startsWith('>');
    const full = marked.endsWith('|');
    const text = marked.replace(/^>|\|$/g, '');
    return [{ text, x: setIn ? x + size * 1.5 : x, y: y + i * leading, size, to: full ? right : undefined, ...style }];
  });
}

interface Drawn {
  pictures?: Box[];
  shapes?: Box[];
  scanned?: boolean;
  width?: number;
}

export function pageOf(lines: SetLine[], { pictures = [], shapes = [], scanned = false, width = 400 }: Drawn = {}): PageRead {
  return { width, height: 600, turn: 0, mirrored: false, words: lines.flatMap(wordsOf), pictures, shapes, scanned, unknown: 0 };
}

/** A page of plain paragraphs, from which a book's usual size, leading and first lines are told. */
export const plainPage = (setIn: boolean) => pageOf(set(Array.from({ length: 8 }, () => {
  const paragraph = ['The harbour was quiet that year and nobody could say|', 'why the boats had stopped coming in with the tide|', 'or who had lit the lamp.'];
  return setIn ? [`>${paragraph[0]}`, ...paragraph.slice(1)] : [...paragraph, ''];
}).flat()));
