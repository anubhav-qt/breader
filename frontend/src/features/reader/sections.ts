import { printOf } from '@breader/shared/ai';
import { readingsIn } from '../../books/furigana';
import type { FlowBook, LoadedBook } from '../../books/types';
import { collectBlocks, isQuiet, picturesIn, sentenceAt, type Pic } from './dom';
import type { Paragraph, Sentence } from './narration';
import { sentencesIn } from './sentences';

/*
 * A chapter's blocks as sentences to read, whether it's the one on screen (FlowView.tsx) or a PDF's
 * shown as its pages (PdfView.tsx).
 */

const textOf = (el: HTMLElement) => el.textContent ?? '';

export interface Parsed {
  blocks: HTMLElement[];
  pics: Pic[];
}

/** A chapter parsed apart from the page, so nothing in it loads: the same blocks and pictures the page would have. */
export function parseSection(book: FlowBook, i: number): Parsed | null {
  const html = book.sections[i]?.html;
  if (html === undefined) return null;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const blocks = collectBlocks(doc.body);
  return { blocks, pics: picturesIn(doc.body, blocks) };
}

export function printOfSection(book: FlowBook, i: number): string | null {
  const parsed = parseSection(book, i);
  if (!parsed) return null;
  return printOf(parsed.blocks.map(textOf));
}

interface From {
  /** From this block on, and this far into it; all of them when it's left out. */
  block?: number;
  offset?: number;
  /** Pictures before that point to stop at too. */
  seen?: (n: number) => boolean;
  /** Footnotes too: they're shown and found, but never read aloud. */
  notes?: boolean;
  /** The language its sentences end by (sentences.ts). */
  lang?: string;
}

/** A chapter's sentences in order, with a stop at each picture where it falls among them. */
export function inOrder(section: number, blocks: HTMLElement[], pics: Pic[], { block = -1, offset = 0, seen = () => false, notes = false, lang }: From = {}): Sentence[] {
  const out: Sentence[] = [];
  const at = new Map<number, number[]>();
  pics.forEach((p, n) => {
    if (p.block > block || (p.block === block && (!p.inside || offset === 0)) || seen(n)) at.set(p.block, [...(at.get(p.block) ?? []), n]);
  });
  const stops = (b: number, inside: boolean) => {
    for (const n of at.get(b) ?? []) if (pics[n].inside === inside) out.push({ section, block: Math.max(0, b), start: 0, end: 0, text: '', pic: n });
  };
  stops(-1, false);
  blocks.forEach((el, b) => {
    stops(b, true);
    if (b >= block && (notes || !isQuiet(el))) {
      const text = textOf(el);
      const readings = readingsIn(el);
      for (const [start, end] of sentencesIn(text, b === block ? offset : 0, lang)) out.push({ section, block: b, start, end, text: text.slice(start, end), readings });
    }
    stops(b, false);
  });
  return out;
}

/** Paragraphs get numbers: blocks with words, not headings (the chapter's title isn't paragraph 1). */
export const isParagraph = (el: HTMLElement) => !/^H[1-6]$/.test(el.tagName) && !isQuiet(el) && /[\p{L}\p{N}]/u.test(textOf(el));

/** A chapter's paragraphs with their numbers, each by its first sentence. */
export function paragraphsIn(section: number, blocks: HTMLElement[], lang?: string): Paragraph[] {
  const out: Paragraph[] = [];
  blocks.forEach((el, block) => {
    if (!isParagraph(el)) return;
    const text = textOf(el);
    const [first] = sentencesIn(text, 0, lang);
    if (first) out.push({ n: out.length + 1, s: { section, block, start: first[0], end: first[1], text: text.slice(first[0], first[1]) } });
  });
  return out;
}

/** The sentence to show on the library card for a place; headings and pictures defer to the next real text. */
export function lineAt(blocks: HTMLElement[], block: number, offset: number): string {
  const isHeading = (el: HTMLElement) => /^H[1-6]$/.test(el.tagName);
  const el = blocks[block];
  if (el && textOf(el).trim() && !isHeading(el)) return sentenceAt(textOf(el), offset);
  for (const next of blocks.slice(block + 1, block + 40)) {
    if (!isHeading(next) && textOf(next).trim()) return sentenceAt(textOf(next), 0);
  }
  return '';
}

/** The sentence a character of a block is in. */
export function sentenceOf(section: number, block: number, el: HTMLElement, at: number, lang?: string): Sentence | null {
  const text = textOf(el);
  const all = sentencesIn(text, 0, lang);
  const found = all.find(([, end]) => at < end) ?? all[all.length - 1];
  if (!found) return null;
  return { section, block, start: found[0], end: found[1], text: text.slice(found[0], found[1]) };
}

/** Whether a sentence kept from before is still where it was: a PDF read better since has its paragraphs elsewhere. */
export function stillThere(book: LoadedBook, s: Sentence): boolean {
  if (book.kind !== 'flow') return true;
  const el = parseSection(book, s.section)?.blocks[s.block];
  return !!el && textOf(el).slice(s.start, s.end) === s.text;
}
