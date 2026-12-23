import type { Figure } from './figures';
import type { Box, PageRead, Word } from './page';
import { lastWhere } from './last';

/*
 * A page's words as lines, in the order they're read. Words that stand side by side make a line,
 * and where many lines leave the same gap at the same place, the page is in columns: each column is
 * read down before the next. A line that runs across the gap (a title, a wide caption) ends the
 * columns over it, and new ones start below.
 */

/** A run of one line's words. `first` counts the page's words, which are in the file's order. */
export interface Run {
  first: number;
  count: number;
}

export interface Line {
  text: string;
  x0: number;
  x1: number;
  /** Where its letters stand. */
  y: number;
  /** How big most of its letters are. */
  size: number;
  /** How wide its first word is, or its first letter where words have no spaces between them. */
  lead: number;
  /** Most of its letters are bold, in italics, or all as wide as each other. */
  bold: boolean;
  italic: boolean;
  mono: boolean;
  /** Its first words alone are bold: "syntax: The rules that..." */
  opensBold?: boolean;
  runs: Run[];
  /** It starts with a big first letter: joined to the rest of its word ("It"), or a word of its own ("A"). */
  capital?: 'joined' | 'alone';
  /** Not words: a picture or a table, shown as the page prints it. */
  figure?: Figure;
}

/** Lines read one after another, down one column. */
export interface Column {
  lines: Line[];
}

/** Words that follow each other on a line with no wide gap between them. */
export interface Chunk extends Line {
  words: number;
}

/** A gap this wide, in letter sizes, may be one between columns; nothing narrower is. */
const WIDE = 0.9;
/** Lines that have to share a gap for it to be one between columns. */
const COLUMN_LINES = 4;
/** The narrowest a column can be, in letter sizes: less is a list's numbers. */
const NARROWEST = 7;

const WITHOUT_SPACES = /[\u3005\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/gu;
/** Whether text is in a script written without spaces: Chinese or Japanese. */
export const isUnspaced = (text: string) => (text.match(WITHOUT_SPACES)?.length ?? 0) > text.length / 3;
/** About how many words a text has: in Chinese and Japanese, two letters are one. */
export function wordCount(text: string): number {
  if (isUnspaced(text)) return Math.ceil(letterCount(text) / 2);
  return text.split(' ').length;
}

export const letterCount = (text: string) => text.replace(/\s+/g, '').length;

/** The value most of the weight is on, to the nearest step. */
export function usual(values: Array<[value: number, weight: number]>, step: number): number | null {
  const weights = new Map<number, number>();
  for (const [value, weight] of values) {
    const near = Math.round(value / step) * step;
    weights.set(near, (weights.get(near) ?? 0) + weight);
  }
  let best: number | null = null;
  let most = 0;
  for (const [value, weight] of weights) {
    if (weight <= most) continue;
    best = value;
    most = weight;
  }
  return best;
}

/* Chunks */

/** The text of a page's words from `first` on, with a space between those that aren't glued. */
export function textOf(words: Word[], runs: Run[]): string {
  let text = '';
  for (const run of runs) {
    for (let i = run.first; i < run.first + run.count; i++) {
      if (text && !(words[i].glued && i > run.first)) text += ' ';
      text += words[i].text;
    }
  }
  return text;
}

/** How wide a line's first word is, in all its styles. */
function leadOf(words: Word[], { first, count }: Run): number {
  const { text, x0, x1 } = words[first];
  if (isUnspaced(text)) return (x1 - x0) / text.length;
  let last = first;
  while (last + 1 < first + count && words[last + 1].glued) last++;
  return words[last].x1 - x0;
}

/** The place and size of a line's words, going by most of its letters and not a raised mark. */
function lineOf(words: Word[], runs: Run[]): Line {
  const all = runs.flatMap((run) => words.slice(run.first, run.first + run.count));
  const size = usual(all.map((w) => [w.size, w.text.length]), 0.1) ?? all[0].size;
  const main = all.filter((w) => Math.abs(w.size - size) < size * 0.1);
  const y = usual(main.map((w) => [w.y, w.text.length]), 0.5) ?? all[0].y;
  const letters = all.reduce((n, w) => n + w.text.length, 0);
  const mostly = (is: (w: Word) => boolean) => all.reduce((n, w) => n + (is(w) ? w.text.length : 0), 0) > letters * 0.8;
  const bold = mostly((w) => w.bold);
  return {
    text: textOf(words, runs),
    x0: Math.min(...all.map((w) => w.x0)),
    x1: Math.max(...all.map((w) => w.x1)),
    y, size, runs,
    lead: leadOf(words, runs[0]),
    bold,
    opensBold: all[0].bold && !bold,
    italic: mostly((w) => w.italic),
    mono: mostly((w) => w.mono),
  };
}

/** Whether a word goes on along the line of the one before it, with no wide gap. */
function goesOn(word: Word, before: Word): boolean {
  const size = Math.max(word.size, before.size);
  const gap = word.x0 - before.x1;
  if (gap < -size * 0.6 || gap > size * WIDE) return false;
  if (word.glued) return true;
  return Math.abs(word.y - before.y) < size * 0.5;
}

export function chunksOf({ words }: PageRead): Chunk[] {
  const runs: Run[] = [];
  words.forEach((word, i) => {
    const run = runs[runs.length - 1];
    if (run && goesOn(word, words[i - 1])) run.count++;
    else runs.push({ first: i, count: 1 });
  });
  const chunks = runs.map((run) => ({ ...lineOf(words, [run]), words: run.count }));
  const joined = joinedUp(words, chunks);
  for (const chunk of joined) if (isUnspaced(chunk.text)) chunk.words = wordCount(chunk.text);
  return joined;
}

const onOneLine = (a: Line, b: Line) => Math.abs(a.y - b.y) < Math.min(a.size, b.size) * 0.4;

/** Chunks the file draws apart (a word in italics drawn after the rest) put together where they touch. */
function joinedUp(words: Word[], chunks: Chunk[]): Chunk[] {
  const out: Chunk[] = [];
  const sorted = [...chunks].sort((a, b) => a.x0 - b.x0);
  for (const chunk of sorted) {
    const before = lastWhere(out, (c) => {
      const size = Math.max(c.size, chunk.size);
      const gap = chunk.x0 - c.x1;
      return onOneLine(c, chunk) && gap > -size * 0.3 && gap < size * 0.6;
    });
    if (!before) {
      out.push(chunk);
      continue;
    }
    const runs = [...before.runs, ...chunk.runs];
    Object.assign(before, lineOf(words, runs), { words: before.words + chunk.words });
  }
  // As the file had them, which says which is first of two at one height.
  return out.sort((a, b) => a.runs[0].first - b.runs[0].first);
}

/* Columns */

/** How far two lines stand side by side, as a share of the smaller one's height. */
function beside(a: Line, b: Line): number {
  const top = Math.max(a.y - a.size, b.y - b.size);
  const bottom = Math.min(a.y, b.y);
  return (bottom - top) / Math.min(a.size, b.size);
}

/** Whether a line runs across a gap between columns, and not a word too far. */
export const crosses = (line: Line, x: number) => line.x0 < x - line.size * 3 && line.x1 > x + line.size * 3;

/** The middle of the gap between a page's columns, or null when its lines run the whole way across. */
export function gutterIn(chunks: Chunk[]): number | null {
  const pairs: Array<{ left: Chunk; right: Chunk }> = [];
  const worded = chunks.filter((c) => !c.figure);
  for (const left of worded) {
    const right = worded
      .filter((c) => c.x0 - left.x1 > left.size * WIDE && beside(c, left) > 0.3)
      .sort((a, b) => a.x0 - b.x0)[0];
    if (right) pairs.push({ left, right });
  }
  let best: number | null = null;
  let most = 0;
  for (const { right } of pairs) {
    const sharing = pairs.filter((p) => Math.abs(p.right.x0 - right.x0) < 3);
    const heights = new Set(sharing.map((p) => Math.round(p.left.y)));
    if (heights.size < COLUMN_LINES || heights.size <= most) continue;
    if (!isColumn(sharing.map((p) => p.left)) || !isColumn(sharing.map((p) => p.right))) continue;
    const middle = (right.x0 + Math.max(...sharing.map((p) => p.left.x1))) / 2;
    // Lines among them that run over the gap say it's only wide spaces that happen to line up.
    const top = Math.min(...sharing.map((p) => p.left.y));
    const bottom = Math.max(...sharing.map((p) => p.left.y));
    const over = chunks.filter((c) => c.y > top && c.y < bottom && crosses(c, middle));
    if (over.length > heights.size / 4) continue;
    best = middle;
    most = heights.size;
  }
  return best;
}

/** Whether lines are wide and wordy enough to be a column of text, not a list's numbers or a table's cells. */
function isColumn(lines: Chunk[]): boolean {
  if (lines.length < COLUMN_LINES) return false;
  const widths = lines.map((l) => (l.x1 - l.x0) / l.size).sort((a, b) => a - b);
  const words = lines.map((l) => l.words).sort((a, b) => a - b);
  const middle = Math.floor(lines.length / 2);
  // An index's lines are short: "factory function, 188".
  const indexed = lines.filter((l) => /\p{L}.*\d$/u.test(l.text)).length > lines.length * 0.6;
  return widths[middle] >= NARROWEST && (words[middle] >= 3 || indexed);
}

const byHeight = (a: Line, b: Line) => a.y - b.y || a.x0 - b.x0;

/** Words by where they stand along the line, as runs of the page's words. */
function runsAlong(words: Word[], chunks: Chunk[]): Run[] {
  const all = chunks.flatMap((c) => c.runs).flatMap((run) => Array.from({ length: run.count }, (_, i) => run.first + i));
  all.sort((a, b) => words[a].x0 - words[b].x0 || a - b);
  const runs: Run[] = [];
  for (const i of all) {
    const run = runs[runs.length - 1];
    if (run && run.first + run.count === i) run.count++;
    else runs.push({ first: i, count: 1 });
  }
  return runs;
}

/** Whether small letters stand over, under or inside a line, as a fraction's do. */
function hangsOn(small: Chunk, line: Chunk): boolean {
  if (line.figure || small.size > line.size * 0.85 || small.words > 3) return false;
  const near = small.y > line.y - line.size * 0.95 && small.y < line.y + line.size * 0.75;
  return near && small.x0 > line.x0 - line.size && small.x1 < line.x1 + line.size * 2;
}

/** Chunks side by side as whole lines, from the top down. */
function linesFrom(words: Word[], chunks: Chunk[]): Line[] {
  const rows: Chunk[][] = [];
  const small: Chunk[] = [];
  for (const chunk of [...chunks].sort(byHeight)) {
    const row = lastWhere(rows, (r) => !r[0].figure && onOneLine(r[0], chunk));
    if (chunk.figure) rows.push([chunk]);
    else if (row) row.push(chunk);
    else if (chunks.some((c) => c !== chunk && hangsOn(chunk, c))) small.push(chunk);
    else rows.push([chunk]);
  }
  for (const chunk of small) {
    const row = rows.find((r) => r.some((c) => hangsOn(chunk, c)));
    if (row) row.push(chunk);
    // What it hangs on hangs on another line itself.
    else rows.push([chunk]);
  }
  rows.sort(([a], [b]) => byHeight(a, b));
  return rows.map((row) => {
    if (row.length === 1) return row[0];
    return lineOf(words, runsAlong(words, row));
  });
}

/** A page's chunks by the columns they're in: those over them all first, then each column's own. */
export function byColumn(chunks: Chunk[]): Chunk[][] {
  const gutter = gutterIn(chunks);
  if (gutter === null) return [chunks];
  const over = chunks.filter((c) => crosses(c, gutter));
  const beside = chunks.filter((c) => !crosses(c, gutter));
  const isRight = (c: Chunk) => c.x0 + c.x1 >= gutter * 2;
  return [over, ...byColumn(beside.filter((c) => !isRight(c))), ...byColumn(beside.filter(isRight))];
}

/** A page's chunks as columns of lines, in the order they're read. */
export function columnsOf(words: Word[], chunks: Chunk[]): Column[] {
  if (!chunks.length) return [];
  const gutter = gutterIn(chunks);
  if (gutter === null) return [{ lines: linesFrom(words, chunks) }];

  const out: Column[] = [];
  let left: Chunk[] = [];
  let right: Chunk[] = [];
  let across: Chunk[] = [];
  const endColumns = () => {
    if (left.length) out.push(...columnsOf(words, left));
    if (right.length) out.push(...columnsOf(words, right));
    left = [];
    right = [];
  };
  const endAcross = () => {
    if (across.length) out.push({ lines: linesFrom(words, across) });
    across = [];
  };
  for (const chunk of [...chunks].sort(byHeight)) {
    if (crosses(chunk, gutter)) {
      endColumns();
      across.push(chunk);
      continue;
    }
    endAcross();
    if (chunk.x0 + chunk.x1 >= gutter * 2) right.push(chunk);
    else left.push(chunk);
  }
  endColumns();
  endAcross();
  return out;
}

/** How much of `inner` is inside `outer`, 0 to 1. */
export function insideShare(inner: Box, outer: Box): number {
  const width = Math.min(inner.x1, outer.x1) - Math.max(inner.x0, outer.x0);
  const height = Math.min(inner.y1, outer.y1) - Math.max(inner.y0, outer.y0);
  if (width <= 0 || height <= 0) return 0;
  const area = (inner.x1 - inner.x0) * (inner.y1 - inner.y0);
  return area > 0 ? (width * height) / area : 1;
}

export const boxOfLine = (line: Line): Box => ({ x0: line.x0, x1: line.x1, y0: line.y - line.size * 0.8, y1: line.y + line.size * 0.25 });
