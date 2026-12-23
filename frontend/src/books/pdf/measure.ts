import { usual, type Column, type Line } from './lines';

/*
 * What's usual in a book: how big its letters are, how far apart its lines, and how it starts a
 * paragraph. Every page is judged against these.
 */

export interface Measures {
  /** The size of the book's own text. */
  size: number;
  /** From one line of it to the next, in its letters' sizes. */
  leading: number;
  /** How far a paragraph's first line is set in, in letter sizes; 0 in a book that leaves gaps between them instead. */
  indent: number;
  /** How wide a column of its text is. */
  width: number;
  /** Where its text starts from the left, on every other page: a printed book's inner margin is wider. Null where pages are in columns, or say too little. */
  margins: [number | null, number | null];
  /** Its text is in bold, or in letters as wide as each other, so neither means anything. */
  bold: boolean;
  mono: boolean;
}

/** The edges of a column's text. */
export interface Edges {
  left: number;
  right: number;
}

/** Letters this much bigger or smaller than others are another size. */
export const OTHER_SIZE = 1.12;

export const sameSize = (a: number, b: number) => Math.max(a, b) <= Math.min(a, b) * OTHER_SIZE;

/** With the marks of Japanese, Hindi and Arabic too. */
const SENTENCE_END = /[.!?…:;—。！？：；।॥؟۔؛]["”’»)\]」』）】〉》]*$|["”»」』]$/;
/** One with a note's number after its stop: "never once collected.2". */
const NOTED_END = /[^\d\s][.!?…]["”’»)\]]*(?:\d{1,3}|[*†‡§¶∗]{1,3})$/;
export const isEnded = (text: string) => SENTENCE_END.test(text) || NOTED_END.test(text);

/** Lines of the book's text a column needs for its edges to be told from them alone. */
const ENOUGH = 4;
/** A page with fewer lines than this is a title's, or a few words alone: its margins are the book's own. */
const NEARLY_EMPTY = 8;
/** A column this much of the book's width goes the whole way across. */
const WHOLE_WIDTH = 0.95;

/** How far from a book's first-line indent a line may start, in letter sizes, and still be one. */
export const NEAR_INDENT = 0.4;

/**
 * A column's edges: the furthest left that lines share, and how far right most full lines go. A few
 * lines say little, and so does a page of short speech, where every line is set in as a first line
 * (`indent`): the book's own `width` and `margin` go for them.
 */
export function edgesOf(column: Column, size: number, width = 0, margin: number | null = null, indent = 0): Edges {
  const lines = column.lines.filter((l) => !l.figure);
  const body = lines.filter((l) => sameSize(l.size, size));
  const measured = body.length >= 2 ? body : lines;
  if (!measured.length) return { left: 0, right: width };
  const lefts = measured.map((l) => l.x0).sort((a, b) => a - b);
  const shared = lefts.find((left, i) => lefts[i + 1] !== undefined && lefts[i + 1] - left < size * 0.3);
  const left = shared ?? lefts[0];
  const rights = measured.map((l) => l.x1).sort((a, b) => a - b);
  // A page number or a rule's end further out than the rest isn't the edge.
  const right = rights[Math.floor((rights.length - 1) * 0.95)];
  const furthest = rights[rights.length - 1];
  if (margin !== null) {
    // One line as wide as the book's shows the edges by itself.
    const fewWords = lines.length < NEARLY_EMPTY && furthest - left < width * 0.9;
    const isSetIn = indent > 0 && Math.abs((left - margin) / size - indent) < NEAR_INDENT;
    const onlyFirstLines = isSetIn && furthest < margin + width + size / 2;
    if (fewWords || onlyFirstLines) return { left: Math.min(left, margin), right: Math.max(right, margin + width) };
  }
  if (measured.length < ENOUGH) return { left, right: Math.max(right, left + width) };
  return { left, right };
}

const widthOf = (lines: Line[]) => Math.max(0, ...lines.map((l) => l.x1)) - Math.min(Infinity, ...lines.map((l) => l.x0));

export function measuresOf(pages: Column[][]): Measures {
  const columns = pages.flat();
  const lines = columns.flatMap((c) => c.lines).filter((l) => !l.figure);
  const size = usual(lines.map((l) => [l.size, l.text.length]), 0.25) ?? 10;
  const isBody = (l: Line) => sameSize(l.size, size);
  const body = lines.filter(isBody);
  const letters = body.reduce((n, l) => n + l.text.length, 0);
  const share = (is: (l: Line) => boolean) => body.reduce((n, l) => n + (is(l) ? l.text.length : 0), 0) / Math.max(1, letters);

  const gaps: Array<[number, number]> = [];
  /** Those under a line that goes the whole way across, so not between two paragraphs. */
  const within: Array<[number, number]> = [];
  const indents: Array<[number, number]> = [];
  let starts = 0;
  const measured = columns.filter((column) => column.lines.filter((l) => !l.figure && isBody(l)).length > ENOUGH);
  // By its lines that go the whole way: a page of short speech or a poem has hardly any.
  const widths = measured.map((column): [number, number] => {
    const { left, right } = edgesOf(column, size);
    return [right - left, column.lines.filter((l) => !l.figure && l.x1 > right - size * 2).length];
  });
  // A book of a few lines a page has no column to measure: its widest is.
  const widest = Math.max(0, ...columns.map((column) => widthOf(column.lines.filter(isBody))));
  const width = usual(widths, 5) ?? (widest || size * 40);
  for (const column of measured) {
    const own = column.lines.filter((l) => !l.figure);
    const { left, right } = edgesOf(column, size);
    const isWhole = right - left > width * WHOLE_WIDTH;
    own.forEach((line, i) => {
      const above = own[i - 1];
      if (!above || !isBody(line) || !isBody(above)) return;
      const gap = (line.y - above.y) / size;
      if (gap > 0.8 && gap < 3) gaps.push([gap, 1]);
      if (gap > 0.8 && gap < 3 && above.x1 > right - size) within.push([gap, 1]);
      // A paragraph starts after a line that stops short.
      if (!isWhole || above.x1 > right - size * 2 || !isEnded(above.text)) return;
      starts++;
      const indent = (line.x0 - left) / size;
      if (indent > 0.6 && indent < 6) indents.push([indent, 1]);
    });
  }
  const marginOf = (side: number) => {
    const alone = pages.filter((page, i) => i % 2 === side && page.length === 1).map(([column]) => column);
    const full = alone.filter((column) => column.lines.filter(isBody).length > ENOUGH).map((column) => edgesOf(column, size));
    // A page of short speech has every line set in: its left isn't the margin.
    const wide = full.filter(({ left, right }) => right - left > width * WHOLE_WIDTH);
    return usual(wide.map(({ left }) => [left, 1]), 1);
  };
  return {
    size,
    leading: usual(within, 0.05) ?? usual(gaps, 0.05) ?? 1.2,
    indent: indents.length > starts * 0.3 ? usual(indents, 0.25) ?? 0 : 0,
    width,
    margins: [marginOf(0) ?? marginOf(1), marginOf(1) ?? marginOf(0)],
    bold: share((l) => l.bold) > 0.5,
    mono: share((l) => l.mono) > 0.5,
  };
}
