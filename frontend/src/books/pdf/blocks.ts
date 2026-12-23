import { figuresOn, type Figure } from './figures';
import { boxOfLine, chunksOf, columnsOf, insideShare, usual, type Chunk, type Column } from './lines';
import { measuresOf, type Measures } from './measure';
import { asUpright, readPage, type PageRead, type PdfDoc } from './page';
import { BULLET, CHAPTER, groupsOf, ORNAMENT, type Kind } from './paragraphs';
import { runningLines } from './running';
import { blockText, codeText, plainWord, vocabularyOf, type BlockText, type Vocabulary } from './text';

/** A paragraph, a heading or a figure of a PDF, and where it is on its pages. */
export interface Block extends BlockText {
  kind: Kind;
  centred: boolean;
  /** The page it starts on, from 0. */
  page: number;
  /** How far down that page, for what an outline points at. */
  y: number;
  /** How big its letters are, against the book's own. */
  scale: number;
  bold: boolean;
  /** An item of a list marked with a dot, which isn't in its text. */
  bullet: boolean;
  figure?: Figure;
  /** Quarter turns its page's words were turned back by. */
  turn: number;
}

export interface Blocks {
  blocks: Block[];
  measures: Measures;
  /** How many letters its words have, but for those printed on page after page; and the share of all its letters no one can read. */
  letters: number;
  unknown: number;
  /** Pages with words, and pages whose words are a scan's. */
  worded: number;
  scanned: number;
  pages: number;
  /** Pages wider than they're tall, as slides are. */
  wide: number;
}

/** A figure as a line of its page, so it's put in order with the rest. */
function figureLine(figure: Figure, size: number): Chunk {
  const { x0, x1, y1 } = figure.box;
  return { text: '', x0, x1, y: y1, size, lead: 0, runs: [], words: 0, bold: false, italic: false, mono: false, figure };
}

function columnsWithFigures(page: PageRead, chunks: Chunk[]): Column[] {
  const figures = figuresOn(page, chunks);
  const words = chunks.filter((c) => !figures.some((f) => insideShare(boxOfLine(c), f.box) > 0.5));
  const size = words[0]?.size ?? 10;
  return columnsOf(page.words, [...words, ...figures.map((f) => figureLine(f, size))]);
}

/** Fewer letters than this on a page are a number or a speck, not words. */
const FEWEST_LETTERS = 10;

/** Pages read at once: enough to keep pdf.js's worker busy, few enough for a phone's memory. */
const AT_ONCE = 8;

async function readAll(doc: PdfDoc, onPage?: (done: number) => void): Promise<PageRead[]> {
  const reads: PageRead[] = new Array(doc.numPages);
  let next = 0;
  let done = 0;
  const reader = async () => {
    while (next < doc.numPages) {
      const n = next++;
      const page = await doc.getPage(n + 1);
      reads[n] = await readPage(page);
      page.cleanup();
      onPage?.(++done);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, reader));
  return reads;
}

/** All of a PDF's blocks, in the order they're read. */
export async function blocksOf(doc: PdfDoc, onPage?: (done: number) => void): Promise<Blocks> {
  return blocksFrom(await readAll(doc, onPage));
}

/** A scan's letters are measured a little differently word by word: those near the usual size are all that size. */
function evenOut(scans: PageRead[]) {
  const words = scans.flatMap((page) => page.words);
  const size = usual(words.map((w) => [w.size, w.text.length]), 0.5);
  if (!size) return;
  for (const word of words) {
    if (word.size > size * 0.6 && word.size < size * 1.4) word.size = size;
  }
}

/** A word or a number as it's written, with the marks that go around one: "Mrs.", "O’Neil-Smith", "$45.00". */
const WRITTEN = /^[\p{Ps}\p{Pi}"'¿¡]*(?:\p{Lu}?[\p{Ll}\p{Lo}\p{M}]+|\p{Lu}+|\p{Sc}?\d[\d.,:/]*)(?:[-‐–'’](?:\p{L}+|\d+))*[\p{Pe}\p{Pf}"'.,;:!?%]*$/u;

/** Whether a scan's few words are specks and pictures read as letters: "(J^r", "3TJ?VJ". */
function isSpecks(block: Block, vocabulary: Vocabulary): boolean {
  if (block.figure || CHAPTER.test(block.text)) return false;
  const words = block.text.split(/\s+/);
  if (words.length > 8) return false;
  if (words.filter((w) => WRITTEN.test(w)).length >= words.length / 2) return false;
  const known = words.filter((w) => (vocabulary.counts.get(plainWord(w)) ?? 0) >= 3 && plainWord(w).length > 1);
  return known.length < words.length / 2;
}

export function blocksFrom(reads: PageRead[]): Blocks {
  evenOut(reads.filter((page) => page.scanned));
  const chunks = reads.map(chunksOf);
  const running = runningLines(reads.map((page, i) => ({ height: page.height, chunks: chunks[i] })));
  const own = chunks.map((all) => all.filter((c) => !running.has(c)));
  const pages = reads.map((page, i) => columnsWithFigures(page, own[i]));
  const measures = measuresOf(pages);
  const groups = groupsOf(pages, measures);
  const vocabulary = vocabularyOf(groups, reads);
  const blocks = groups.map((group): Block => {
    const [{ page, line }] = group.lines;
    const bullet = group.kind === 'item' && BULLET.test(line.text);
    const read = group.kind === 'code' ? codeText(group, reads) : blockText(group, reads, vocabulary, bullet);
    return {
      ...read, bullet, kind: group.kind, centred: group.centred, page, y: line.y - line.size,
      scale: line.size / measures.size, bold: line.bold, figure: line.figure && { ...line.figure, box: asUpright(line.figure.box, reads[page]) },
      turn: reads[page].turn,
    };
  });
  const lettersOn = (page: PageRead) => page.words.reduce((n, w) => n + w.text.length, 0);
  const letters = reads.reduce((n, r) => n + lettersOn(r), 0);
  const ownLetters = own.map((all) => all.reduce((n, c) => n + c.text.length, 0));
  return {
    blocks: blocks.filter((b) => {
      if (reads[b.page].scanned && isSpecks(b, vocabulary)) return false;
      return b.figure || /[\p{L}\p{N}]/u.test(b.text) || ORNAMENT.test(b.text);
    }),
    measures,
    letters: ownLetters.reduce((n, count) => n + count, 0),
    unknown: letters ? reads.reduce((n, r) => n + r.unknown * lettersOn(r), 0) / letters : 0,
    worded: ownLetters.filter((count) => count >= FEWEST_LETTERS).length,
    scanned: reads.filter((r) => r.scanned).length,
    pages: reads.length,
    wide: reads.filter((r) => r.width > r.height).length,
  };
}
