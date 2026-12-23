import { boxOfLine, byColumn, insideShare, usual, type Chunk } from './lines';
import type { Box, PageRead } from './page';
import { lastWhere } from './last';

/*
 * The parts of a page that aren't lines to read on through: pictures, charts, tables and formulas.
 * Their words only make sense where they stand, so each is shown as the page prints it, and its
 * words are left out of the text.
 */

export interface Figure {
  kind: 'picture' | 'table' | 'formula';
  box: Box;
  /** Mostly a photo or a painting, not lines drawn. */
  photo?: boolean;
}

/** Shapes and pictures this near each other, in points, are one drawing. */
const TOGETHER = 12;
/** The smallest drawing worth showing, in points. */
const SMALLEST = { width: 40, height: 28 };
/** Thinner than this is a line, not a shape. */
const THIN = 2;
/** A picture over this much of the page is the page itself: a scan, or a background. */
const WHOLE_PAGE = 0.8;
/** A gap between a table's cells, in letter sizes. */
const CELL_GAP = 1.1;
/** Rows a table needs. */
const TABLE_ROWS = 3;
/** Words this few over a drawing name its parts. */
const LABEL_WORDS = 5;
/** Letters this much bigger than the page's are a heading's. */
const BIGGER = 1.15;
/** A paragraph's next line is less than this far down, in letter sizes. */
const NEXT_LINE = 1.7;

const widthOf = (box: Box) => box.x1 - box.x0;
const heightOf = (box: Box) => box.y1 - box.y0;
const areaOf = (box: Box) => widthOf(box) * heightOf(box);

/** The box around boxes. One at a time: a plot may have more than a call takes. */
function around(boxes: Box[]): Box {
  const all = { ...boxes[0] };
  for (const { x0, y0, x1, y1 } of boxes) {
    all.x0 = Math.min(all.x0, x0);
    all.y0 = Math.min(all.y0, y0);
    all.x1 = Math.max(all.x1, x1);
    all.y1 = Math.max(all.y1, y1);
  }
  return all;
}

const grown = (box: Box, by: number): Box => ({ x0: box.x0 - by, y0: box.y0 - by, x1: box.x1 + by, y1: box.y1 + by });
const meets = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** Boxes near each other put together, until none are. */
function gathered(boxes: Box[], near: number): Box[] {
  let groups = [...boxes];
  for (let again = true; again;) {
    again = false;
    const next: Box[] = [];
    for (const box of groups) {
      const i = next.findIndex((other) => meets(grown(other, near), box));
      if (i < 0) {
        next.push(box);
        continue;
      }
      next[i] = around([next[i], box]);
      again = true;
    }
    groups = next;
  }
  return groups;
}

/* Drawings */

/** Whether a drawing is a box around words to read (a note set in a frame), not a picture with labels. */
function framesText(box: Box, chunks: Chunk[]): boolean {
  const inside = chunks.filter((c) => insideShare(boxOfLine(c), box) > 0.6);
  const long = inside.filter((c) => c.words >= 5 && c.x1 - c.x0 > widthOf(box) * 0.45);
  return long.length >= 2 && long.length >= inside.length / 2;
}

/** Whether a line goes on from a long one right over it, as a paragraph's last does. */
function endsParagraph(line: Chunk, chunks: Chunk[]): boolean {
  return chunks.some((c) => {
    const down = line.y - c.y;
    return c.words > LABEL_WORDS && down > 0 && down < line.size * NEXT_LINE && c.x0 < line.x1 && c.x1 > line.x0;
  });
}

/** A drawing with the few words that stand right over it or at its sides: they name its parts. */
function withLabels(box: Box, chunks: Chunk[]): Box {
  const size = usual(chunks.map((c) => [c.size, c.text.length]), 0.25) ?? 10;
  const labels = chunks.filter((c) => {
    if (c.words > LABEL_WORDS || c.size > box.y1 - box.y0) return false;
    if (c.size > size * BIGGER || endsParagraph(c, chunks)) return false;
    const own = boxOfLine(c);
    const over = own.y1 <= box.y0 + c.size && box.y0 - own.y1 < c.size * 1.5 && own.x0 > box.x0 - c.size * 3 && own.x1 < box.x1 + c.size * 3;
    return over || (insideShare(own, box) > 0 && insideShare(own, box) <= 0.5);
  });
  return around([box, ...labels.map(boxOfLine)]);
}

function drawingsOn(page: PageRead, chunks: Chunk[]): Box[] {
  const pageArea = page.width * page.height;
  const pictures = page.pictures.filter((p) => areaOf(p) < pageArea * WHOLE_PAGE || chunks.length < 3);
  const shapes = page.shapes.filter((s) => {
    if (areaOf(s) > pageArea * WHOLE_PAGE) return false;
    return widthOf(s) > THIN && heightOf(s) > THIN;
  });
  // A page of thousands of shapes is a map or a pattern: they're looked at in one go.
  const drawn = shapes.length > 2000 ? [around(shapes)] : gathered(shapes, TOGETHER);
  const all = gathered([...pictures, ...drawn], TOGETHER);
  const shown = all.filter((box) => {
    if (widthOf(box) < SMALLEST.width || heightOf(box) < SMALLEST.height) return false;
    return !framesText(box, chunks);
  });
  return shown.map((box) => withLabels(box, chunks));
}

/* Tables */

/** One height of the page: the words at it, cut into cells where there are wide gaps. */
interface Row {
  y: number;
  size: number;
  cells: Chunk[];
}

function rowsOf(chunks: Chunk[]): Row[] {
  const rows: Row[] = [];
  for (const chunk of [...chunks].sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row.y - chunk.y) < Math.min(row.size, chunk.size) * 0.5) row.cells.push(chunk);
    else rows.push({ y: chunk.y, size: chunk.size, cells: [chunk] });
  }
  for (const row of rows) row.cells.sort((a, b) => a.x0 - b.x0);
  return rows;
}

/** A list's mark or number: "•", "(a)", "3.", "10.2". */
const LABEL = /^(?:[•▪◦–—*-]|\(?[\p{L}\d]{1,4}[.)]|\d+(?:\.\d+)*\.?|[A-Z](?:\.\d+)+)$/u;
const PAGE_NUMBER = /^[\divxlc]+$/i;
/** The dots that lead from a chapter's name to its page. */
export const LEADERS = /\s*(?:[.·…_]\s?){4,}\s*/;

/** Whether a row is cut into cells as a table's is, not a list's number and its text, or a contents page's name and its page. */
function isCut({ cells, size }: Row): boolean {
  if (cells.length < 2 || cells.every((c) => c.mono)) return false;
  const gaps = cells.slice(1).map((cell, i) => cell.x0 - cells[i].x1);
  if (Math.max(...gaps) < size * CELL_GAP) return false;
  const named = LABEL.test(cells[0].text) ? cells.slice(1) : cells;
  if (named.length === 1) return false;
  if (named.length > 2) return true;
  const [first, second] = named;
  if (LEADERS.test(first.text)) return false;
  if (PAGE_NUMBER.test(second.text) && first.words > 1) return false;
  // Not a line of prose with one wide space.
  return first.words + second.words <= 12;
}

/** Whether two rows have cells starting, ending or centred at the same places. */
function linesUp(a: Row, b: Row): boolean {
  const near = Math.max(a.size, b.size) * 0.7;
  const shared = a.cells.filter((x) => b.cells.some((y) => {
    if (Math.abs(x.x0 - y.x0) < near || Math.abs(x.x1 - y.x1) < near) return true;
    return Math.abs(x.x0 + x.x1 - y.x0 - y.x1) < near * 2;
  }));
  return shared.length >= Math.min(2, a.cells.length, b.cells.length);
}

const boxOfRow = (row: Row) => around(row.cells.map(boxOfLine));

/** An index's line: "factory function, 188". */
const INDEXED = /\p{L}.*,\s*\d+(?:[-–,\s\d]*)$/u;

/** Whether rows are an index, or names with what each means: words to read, though they line up. */
function isListOfWords(rows: Row[]): boolean {
  const cells = rows.flatMap((r) => r.cells);
  if (cells.filter((c) => INDEXED.test(c.text)).length > cells.length * 0.4) return true;
  const pairs = rows.filter((r) => r.cells.length === 2);
  if (pairs.length < rows.filter(isCut).length * 0.8) return false;
  const told = pairs.filter((r) => r.cells[1].words >= 3 && !/\d/.test(r.cells[1].text));
  return told.length > pairs.length * 0.5;
}

/** Tables between ruled lines as wide as each other, one under the other: over the head, under it, at the foot. */
function ruledTablesOn(page: PageRead, chunks: Chunk[]): Box[] {
  const rules = page.shapes.filter((s) => heightOf(s) <= THIN && widthOf(s) > SMALLEST.width * 2).sort((a, b) => a.y0 - b.y0);
  const sets: Box[][] = [];
  for (const rule of rules) {
    const set = sets.find((s) => Math.abs(s[0].x0 - rule.x0) < 3 && Math.abs(s[0].x1 - rule.x1) < 3);
    if (set) set.push(rule);
    else sets.push([rule]);
  }
  return sets.flatMap((set) => {
    const box = around(set);
    const rows = rowsOf(chunks.filter((c) => insideShare(boxOfLine(c), box) > 0.5));
    if (set.length < 3 || rows.length < 2) return [];
    return rows.filter(isCut).length >= rows.length / 2 ? [box] : [];
  });
}

function tablesOn(page: PageRead, chunks: Chunk[]): Box[] {
  const rows = rowsOf(chunks);
  const out: Box[] = [];
  let table: Row[] = [];
  let cut = 0;
  const end = () => {
    while (table.length && !isCut(table[table.length - 1])) table.pop();
    if (cut >= TABLE_ROWS && cut >= table.length * 0.6 && !isListOfWords(table)) out.push(around(table.map(boxOfRow)));
    table = [];
    cut = 0;
  };
  for (const row of rows) {
    const last = table[table.length - 1];
    if (last && row.y - last.y > Math.max(row.size, last.size) * 3.2) end();
    const lastCut = lastWhere(table, isCut);
    if (isCut(row)) {
      if (lastCut && !linesUp(row, lastCut)) end();
      table.push(row);
      cut++;
      continue;
    }
    // A cell that runs on to a second line, or a row of one cell: part of it while the table goes on.
    const short = widthOf(boxOfRow(row)) < widthOf(around([...table, row].map(boxOfRow))) * 0.75;
    if (table.length && short) table.push(row);
    else end();
  }
  end();

  // The lines ruled over, under and through a table are part of it.
  const rules = page.shapes.filter((s) => heightOf(s) <= THIN || widthOf(s) <= THIN);
  return out.map((box) => around([box, ...rules.filter((r) => meets(grown(box, 10), r) && widthOf(r) < widthOf(box) * 1.6)]));
}

/* Formulas */

/** The number at a formula's side: "(3.1)". */
const FORMULA_NUMBER = /^\(\d+(?:\.\d+)*[a-z]?\)$/;

/** A formula set on lines of its own: mostly letters made for formulas, away from the page's edges. */
function formulasOn(page: PageRead, chunks: Chunk[], textBox: Box): Box[] {
  const mathShare = (chunk: Chunk) => {
    let math = 0;
    let all = 0;
    for (const run of chunk.runs) {
      for (const word of page.words.slice(run.first, run.first + run.count)) {
        all += word.text.length;
        if (word.math || /^[=+\-−×·/()[\]{}|<>≤≥∑∏∫√,.\d]+$/.test(word.text)) math += word.text.length;
      }
    }
    return math / Math.max(1, all);
  };
  const hasMath = (chunk: Chunk) => chunk.runs.some((run) => page.words.slice(run.first, run.first + run.count).some((w) => w.math));
  const found = chunks.filter((chunk) => {
    const setIn = chunk.x0 - textBox.x0 > chunk.size * 2;
    return setIn && hasMath(chunk) && mathShare(chunk) > 0.35;
  });
  if (!found.length) return [];
  const boxes = gathered(found.map(boxOfLine), found[0].size * 0.9);
  // The rest of it, a bracket or a number at its side, comes along; a line of prose beside it says it's no formula.
  return boxes.flatMap((box) => {
    const numbered = chunks.filter((c) => FORMULA_NUMBER.test(c.text) && c.y > box.y0 && c.y - c.size < box.y1);
    const touching = [...numbered, ...chunks.filter((c) => meets(grown(box, 3), boxOfLine(c)))];
    if (touching.some((c) => c.words > 8 && mathShare(c) < 0.35)) return [];
    return [around([box, ...touching.map(boxOfLine)])];
  });
}

/** A page's figures, none of them inside another. */
export function figuresOn(page: PageRead, chunks: Chunk[]): Figure[] {
  if (!chunks.length && !page.pictures.length) return [];
  // A scan's words are read with gaps of their own, which say nothing.
  const ruled = page.scanned ? [] : ruledTablesOn(page, chunks);
  const outside = (boxes: Box[], from: Chunk[]) => from.filter((c) => !boxes.some((box) => insideShare(boxOfLine(c), box) > 0.5));
  const drawings = drawingsOn(page, outside(ruled, chunks)).filter((box) => !ruled.some((r) => insideShare(box, r) > 0.5));
  const free = outside([...ruled, ...drawings], chunks);
  // Each column on its own, or lines side by side in two of them would be a table's.
  const tables = page.scanned ? [] : [...ruled, ...byColumn(free).flatMap((column) => tablesOn(page, column))];
  const rest = outside(tables, free);
  const formulas = rest.length ? formulasOn(page, rest, around(rest.map(boxOfLine))) : [];
  return [
    ...drawings.map((box) => ({ kind: 'picture' as const, box, photo: page.pictures.some((p) => insideShare(box, p) > 0.6) })),
    ...tables.map((box) => ({ kind: 'table' as const, box })),
    ...formulas.map((box) => ({ kind: 'formula' as const, box })),
  ];
}
