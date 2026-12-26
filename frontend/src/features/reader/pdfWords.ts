import { asPrinted, readPage, type Box, type PageRead } from '../../books/pdf/page';
import { onPages } from '../../books/pdf/places';
import type { PdfPages } from '../../books/types';

/*
 * Where a chapter's words are on a PDF's drawn page, so a sentence lights up there as it does in
 * text, and a tap on the page finds the one under it. A page's words are read again as it's needed,
 * the same way they were as the book was opened, so they're the same words in the same order.
 */

/** A word on a page: whose text it's in, and where. */
interface WordAt {
  section: number;
  block: number;
  start: number;
  end: number;
  x0: number;
  x1: number;
  y: number;
  size: number;
  italic: boolean;
}

export interface PageWords {
  read: Pick<PageRead, 'turn' | 'mirrored' | 'width' | 'height'>;
  words: WordAt[];
}

const kept = new WeakMap<PdfPages, Map<number, Promise<PageWords>>>();
/** Those read already, to light at once. */
const ready = new WeakMap<PdfPages, Map<number, PageWords>>();

async function load(pdf: PdfPages, page: number): Promise<PageWords> {
  const from = await pdf.doc.getPage(page + 1);
  const read = await readPage(from);
  // pdf.js keeps the page's drawing steps otherwise.
  from.cleanup();
  const words: WordAt[] = [];
  for (const { section, block } of onPages(pdf.places)[page] ?? []) {
    const { pieces, length } = pdf.places[section][block];
    pieces.forEach((piece, n) => {
      if (piece.page !== page) return;
      const limit = pieces[n + 1]?.start ?? length;
      let at = piece.start;
      for (let i = piece.first; i < piece.first + piece.count; i++) {
        const word = read.words[i];
        if (!word) return;
        if (i > piece.first && !word.glued) at++;
        // A word broken over two lines lost its hyphen: it ends where the rest of it starts.
        const end = Math.min(at + word.text.length, limit);
        words.push({ section, block, start: at, end, x0: word.x0, x1: word.x1, y: word.y, size: word.size, italic: word.italic });
        at = end;
      }
    });
  }
  const { turn, mirrored, width, height } = read;
  return { read: { turn, mirrored, width, height }, words };
}

export function pageWords(pdf: PdfPages, page: number): Promise<PageWords> {
  const pages = kept.get(pdf) ?? new Map<number, Promise<PageWords>>();
  kept.set(pdf, pages);
  let words = pages.get(page);
  if (!words) {
    words = load(pdf, page);
    pages.set(page, words);
    void words.then((w) => {
      const done = ready.get(pdf) ?? new Map<number, PageWords>();
      done.set(page, w);
      ready.set(pdf, done);
    }, () => pages.delete(page));
  }
  return words;
}

export const wordsReady = (pdf: PdfPages, page: number): PageWords | null => ready.get(pdf)?.get(page) ?? null;

/** The box around some of a text's characters on a line, tall enough for its letters' tails. */
interface LineBox extends Box {
  /** Where its letters stand, and how big they are. */
  y: number;
  size: number;
  /** Its first and last words are in italics. */
  startsItalic: boolean;
  endsItalic: boolean;
}

/** The lines that characters [start, end) of a block are on, among the page's words. */
function linesOf(words: WordAt[], section: number, block: number, start: number, end: number): LineBox[] {
  const lines: Omit<LineBox, 'y0' | 'y1'>[] = [];
  for (const word of words) {
    if (word.section !== section || word.block !== block || word.end <= start || word.start >= end) continue;
    const { y, size, italic } = word;
    const each = (word.x1 - word.x0) / Math.max(1, word.end - word.start);
    const x0 = word.x0 + Math.max(0, start - word.start) * each;
    const x1 = word.x1 - Math.max(0, word.end - end) * each;
    const line = lines[lines.length - 1];
    // A raised letter or a bigger one is on the line all the same.
    if (line && Math.abs(line.y - y) < line.size * 0.6 && x0 > line.x1 - line.size) {
      if (x1 > line.x1) Object.assign(line, { x1, endsItalic: italic });
      if (size > line.size) Object.assign(line, { size, y });
    } else lines.push({ x0, x1, y, size, startsItalic: italic, endsItalic: italic });
  }
  return lines.map((line, i) => {
    const { x0, x1, y, size } = line;
    const next = lines[i + 1];
    let y1 = y + size * 0.3;
    // Lines set close together share an edge, and never lie over each other.
    if (next && next.y > y) y1 = Math.min(y1, next.y - next.size * 0.9);
    return { ...line, x0: x0 - size * 0.05, x1: x1 + size * 0.05, y0: y - size * 0.9, y1 };
  });
}

/** Where characters [start, end) of a block are on a page: a box for each line, on the page as printed. */
export function boxesOf({ read, words }: PageWords, section: number, block: number, start: number, end: number): Box[] {
  return linesOf(words, section, block, start, end).map((line) => asPrinted(line, read));
}

/** How far a letter in italics leans out of its own width, for each point of its size. */
const LEAN = 0.2;

/** The two places a line's letters in italics lean out to: an f's top over the space after it, its tail under the one before. */
function leansOf({ x0, x1, y0, y1, y, size, startsItalic, endsItalic }: LineBox): Box[] {
  const leans: Box[] = [];
  if (endsItalic) leans.push({ x0: x1, x1: x1 + size * LEAN, y0, y1: y - size * 0.35 });
  if (startsItalic && y1 > y) leans.push({ x0: x0 - size * LEAN, x1: x0, y0: y, y1 });
  return leans;
}

/** The same boxes, and with them all that letters in italics lean out to, so no letter is lit in part. */
export function inkOf({ read, words }: PageWords, section: number, block: number, start: number, end: number): Box[] {
  const lines = linesOf(words, section, block, start, end);
  // Words that run right to left may lean either way.
  const leans = read.mirrored ? [] : lines.flatMap(leansOf);
  return [...lines, ...leans].map((box) => asPrinted(box, read));
}

/** Where a place in a block is on a page: the word there, or the next one after a space, or the block's last there. */
export function boxAt(page: PageWords, section: number, block: number, offset: number): Box | null {
  const own = page.words.filter((w) => w.section === section && w.block === block && w.end > w.start);
  const word = own.find((w) => w.end > offset) ?? own[own.length - 1];
  if (!word) return null;
  return boxesOf(page, section, block, word.start, word.end)[0] ?? null;
}

/** How far a point of the page as printed is from some of a word's letters; off its line counts for more. */
function awayFrom(word: Pick<WordAt, 'x0' | 'x1' | 'y' | 'size'>, read: PageWords['read'], x: number, y: number): number {
  const box = asPrinted({ x0: word.x0, x1: word.x1, y0: word.y - word.size, y1: word.y + word.size * 0.4 }, read);
  const across = Math.max(box.x0 - x, 0, x - box.x1);
  const down = Math.max(box.y0 - y, 0, y - box.y1);
  return across + down * 3;
}

/** Which character of a word is nearest a point: a whole line of Japanese is one word. */
function letterNear(word: WordAt, read: PageWords['read'], x: number, y: number): number {
  const each = (word.x1 - word.x0) / Math.max(1, word.end - word.start);
  let nearest = word.start;
  let least = Infinity;
  for (let at = word.start; at < word.end; at++) {
    const x0 = word.x0 + (at - word.start) * each;
    const away = awayFrom({ ...word, x0, x1: x0 + each }, read, x, y);
    if (away >= least) continue;
    nearest = at;
    least = away;
  }
  return nearest;
}

/** The place in the text at a point of the page as printed, or the nearest one on its line; none away from the words. */
export function wordNear(page: PageWords, x: number, y: number): { section: number; block: number; at: number } | null {
  let nearest: WordAt | null = null;
  let least = Infinity;
  for (const word of page.words) {
    const away = awayFrom(word, page.read, x, y);
    if (away >= least || away > word.size * 2) continue;
    nearest = word;
    least = away;
  }
  if (!nearest) return null;
  return { section: nearest.section, block: nearest.block, at: letterNear(nearest, page.read, x, y) };
}
