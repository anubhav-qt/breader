import { usual, type Chunk } from './lines';
import { CHAPTER } from './paragraphs';

/*
 * What's printed on page after page and isn't the book's own words: page numbers, and the titles
 * over and under the text. Found from the whole book at once: a number that goes up as the pages
 * do is the page's number wherever it stands, and the heights those numbers and repeated titles are
 * at are where every running line is, even one said only once ("1.3. The first program  3").
 */

/** What's needed of a page here. */
export interface PageChunks {
  height: number;
  chunks: Chunk[];
}

/** Rows looked at from the top of a page, and from its bottom. */
const EDGE_ROWS = 3;
/** Pages a number's place or a title has to be on to count. */
const ENOUGH = 3;
/** How near two pages have to be for the same words at the same height to be a running title. */
const NEAR = 12;
/** Heights this near each other, in points, are the same one. */
const SAME_HEIGHT = 3;

interface Row {
  page: number;
  edge: 'top' | 'bottom';
  /** From the page's edge. */
  height: number;
  text: string;
  chunks: Chunk[];
  /** How far it is to the next row in from the page's edge. */
  gap: number;
}

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };

export function romanNumber(text: string): number | null {
  if (!/^[ivxlcdm]+$/i.test(text)) return null;
  const digits = [...text.toLowerCase()].map((c) => ROMAN[c]);
  let total = 0;
  digits.forEach((value, i) => {
    if (value < (digits[i + 1] ?? 0)) total -= value;
    else total += value;
  });
  return total;
}

interface EndNumber {
  kind: 'digits' | 'roman';
  value: number;
}

/** The numbers a row starts or ends with, which may be its page's: "22 THE REPORT", "– 7 –", "xviii PREFACE". */
function endNumbers(text: string): EndNumber[] {
  const words = text.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/);
  const ends = [...new Set([words[0], words[words.length - 1]])];
  return ends.flatMap((word): EndNumber[] => {
    if (/^\d{1,4}$/.test(word)) return [{ kind: 'digits', value: Number(word) }];
    const roman = romanNumber(word);
    return roman === null ? [] : [{ kind: 'roman', value: roman }];
  });
}

/** A page's words in rows, from the top down. */
function rowsOf({ chunks }: PageChunks): Chunk[][] {
  const rows: Chunk[][] = [];
  for (const chunk of [...chunks].sort((a, b) => a.y - b.y)) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row[0].y - chunk.y) < Math.min(row[0].size, chunk.size) * 0.5) row.push(chunk);
    else rows.push([chunk]);
  }
  return rows;
}

const wordsIn = (row: Chunk[]) => [...row].sort((a, b) => a.x0 - b.x0).map((c) => c.text).join(' ');

/** The rows nearest a page's top and its bottom, from its edge in. */
function edgeRows(page: number, height: number, rows: Chunk[][]): Row[] {
  const from = (edge: Row['edge'], inward: Chunk[][]) => inward.slice(0, EDGE_ROWS).map((row, i): Row => {
    const { y } = row[0];
    const next = inward[i + 1];
    const gap = next ? Math.abs(next[0].y - y) : Infinity;
    return { page, edge, height: edge === 'top' ? y : height - y, text: wordsIn(row), chunks: row, gap };
  });
  return [...from('top', rows), ...from('bottom', [...rows].reverse())];
}

/** How far each kind of page number is from the page's place in the file, where enough pages agree. */
function numberShifts(rows: Row[]): Set<string> {
  const pages = new Map<string, Set<number>>();
  for (const row of rows) {
    for (const { kind, value } of endNumbers(row.text)) {
      const shift = `${row.edge} ${kind} ${value - row.page}`;
      pages.set(shift, (pages.get(shift) ?? new Set()).add(row.page));
    }
  }
  return new Set([...pages].filter(([, on]) => on.size >= ENOUGH).map(([shift]) => shift));
}

/** A running title is the same on its pages but for its numbers. */
const wording = (text: string) => text.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();

const alikeKey = (row: Row) => `${row.edge} ${wording(row.text)}`;

function countOf(texts: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const text of texts) counts.set(text, (counts.get(text) ?? 0) + 1);
  return counts;
}

/** A running line is further from the text than its lines are from each other, by this much. */
const STANDS_APART = 1.2;
/** Bigger than the book's text by this much, letters are a chapter's name or its number. */
const BIGGER = 1.15;
const NUMBER_ALONE = /^(?:\d{1,3}|[ivxlc]{1,7})\.?$/i;

/** Whether a page's row is a heading: a name set big, or a big number right over one. */
function isHeading(row: Row, next: Row | undefined, size: number): boolean {
  const [chunk, more] = row.chunks;
  // A title with its page's number at the other side is a running one.
  if (row.edge !== 'top' || chunk.size < size * BIGGER || more) return false;
  if (!NUMBER_ALONE.test(row.text)) return true;
  if (!next) return false;
  const [name] = next.chunks;
  return name.size > size * BIGGER && name.y - chunk.y < name.size * 3;
}

/** Every page's running lines: its number, and the titles that go with it. */
export function runningLines(pages: PageChunks[]): Set<Chunk> {
  const size = usual(pages.flatMap(({ chunks }) => chunks.map((c): [number, number] => [c.size, c.text.length])), 0.25) ?? 10;
  const rowsBy = pages.map(rowsOf);
  const byPage = rowsBy.map((rows, i) => edgeRows(i, pages[i].height, rows));
  const steps = rowsBy.flatMap((rows) => rows.slice(1).map((row, i): [number, number] => [row[0].y - rows[i][0].y, 1]));
  const lineStep = usual(steps, 0.5) ?? 0;

  const said = countOf(byPage.flat().map((row) => row.text));
  const saidInside = countOf(rowsBy.flatMap((rows) => rows.slice(EDGE_ROWS, -EDGE_ROWS).map(wordsIn)));
  const alike = new Map<string, Row[]>();
  for (const row of byPage.flat()) alike.set(alikeKey(row), [...(alike.get(alikeKey(row)) ?? []), row]);

  /** Whether a row is the book's own words, wherever it stands and whatever number it has. */
  const isOwn = (row: Row, next: Row | undefined) => {
    // One said again on page after page is a running title, however big.
    if (isHeading(row, next, size) && said.get(row.text)! < ENOUGH) return true;
    // Chapters each named once, by their number. A running title says its chapter's again on the next page.
    if (CHAPTER.test(row.text) && alike.get(alikeKey(row))!.every((r) => said.get(r.text) === 1)) return true;
    // A play's speakers are named at the top of pages, and in the middle of them.
    return (saidInside.get(row.text) ?? 0) >= ENOUGH && !NUMBER_ALONE.test(row.text);
  };
  const own = new Set(byPage.flatMap((rows) => rows.filter((row, i) => isOwn(row, rows[i + 1]))));
  const all = byPage.flat().filter((row) => !own.has(row));
  const shifts = numberShifts(all);
  const numbered = (row: Row) => {
    // The text goes right on from it: it's a line of the text.
    if (!NUMBER_ALONE.test(row.text) && row.gap <= lineStep * STANDS_APART) return false;
    return endNumbers(row.text).some(({ kind, value }) => shifts.has(`${row.edge} ${kind} ${value - row.page}`));
  };

  const repeated = (row: Row) => {
    const same = alike.get(alikeKey(row))!.filter((r) => {
      const near = Math.abs(r.page - row.page) <= NEAR;
      return near && Math.abs(r.height - row.height) < SAME_HEIGHT;
    });
    return new Set(same.map((r) => r.page)).size >= ENOUGH;
  };

  // The heights running lines stand at, each with how many pages have one there.
  const heights = { top: new Map<number, number>(), bottom: new Map<number, number>() };
  const known = new Set(all.filter((row) => numbered(row) || repeated(row)));
  for (const edge of ['top', 'bottom'] as const) {
    for (const row of known) {
      if (row.edge !== edge) continue;
      const near = usual([[row.height, 1]], SAME_HEIGHT)!;
      heights[edge].set(near, (heights[edge].get(near) ?? 0) + 1);
    }
  }
  const isRunning = (row: Row) => {
    if (own.has(row)) return false;
    const near = usual([[row.height, 1]], SAME_HEIGHT)!;
    const steps = [near - SAME_HEIGHT, near, near + SAME_HEIGHT];
    const pagesThere = steps.reduce((n, at) => n + (heights[row.edge].get(at) ?? 0), 0);
    // One that isn't a number or a title said elsewhere goes only by where it stands, so more pages have to agree.
    const needed = known.has(row) ? ENOUGH : Math.max(ENOUGH, pages.length / 10);
    return pagesThere >= needed;
  };

  const out = new Set<Chunk>();
  for (const rows of byPage) {
    for (const edge of ['top', 'bottom'] as const) {
      // From the edge in, until the book's own words begin.
      for (const row of rows.filter((r) => r.edge === edge)) {
        if (!isRunning(row)) break;
        row.chunks.forEach((chunk) => out.add(chunk));
      }
    }
  }
  return out;
}
