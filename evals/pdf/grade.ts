import '../../ai/tools/dom.ts';
import { giveDirections } from '../../frontend/src/books/direction.ts';
import type { PdfText } from '../../frontend/src/books/pdf/book.ts';
import { fromPage, toPage, type Places } from '../../frontend/src/books/pdf/places.ts';
import type { FlowBook, Position } from '../../frontend/src/books/types.ts';
import { collectBlocks } from '../../frontend/src/features/reader/dom.ts';

/*
 * The PDF golden set's graders, all plain code: a read PDF is cut into blocks as the reader cuts
 * them, then held against what its case expects. Each failure is one line of plain English.
 */

export type StyleName = 'b' | 'i' | 'code' | 'sup' | 'sub';

/** Only what a case is about is filled in, and only that is checked. */
export interface Expect {
  /** Every <p> that is no list item and no footnote, in order; a block quote's are among them. */
  paragraphs?: string[];
  paragraphsInclude?: string[];
  quotes?: string[];
  headings?: string[];
  items?: string[];
  notes?: string[];
  marks?: string[];
  code?: string[];
  figures?: { count: number; captions?: string[] };
  chapters?: string[];
  /** Each entry of the contents: its title and how deep it sits. */
  toc?: Array<[string, number]>;
  /** Words that must be nowhere in the text. */
  never?: string[];
  readable?: boolean;
  plain?: boolean;
  styles?: Partial<Record<StyleName, string[]>>;
  dir?: 'rtl' | 'ltr';
}

export interface Case {
  id: string;
  file: string;
  why: string;
  expect: Expect;
}

export type Kind = 'paragraph' | 'heading' | 'item' | 'note' | 'code' | 'figure' | 'other';

export interface ReadBlock {
  kind: Kind;
  text: string;
  quoted: boolean;
}

/** A PDF as the reader has it. */
export interface Read {
  /** Each chapter's blocks. */
  sections: ReadBlock[][];
  chapters: string[];
  toc: Array<[string, number]>;
  marks: string[];
  styles: Record<StyleName, string[]>;
  readable: boolean;
  plain: boolean;
  dir: 'rtl' | 'ltr';
}

const STYLES: StyleName[] = ['b', 'i', 'code', 'sup', 'sub'];

function kindOf(el: HTMLElement): Kind {
  const tag = el.tagName.toLowerCase();
  if (el.closest('aside')) return 'note';
  if (tag === 'figure') return 'figure';
  if (tag === 'pre') return 'code';
  if (/^h[1-6]$/.test(tag)) return 'heading';
  if (tag === 'li' || el.hasAttribute('data-item')) return 'item';
  if (tag === 'p') return 'paragraph';
  return 'other';
}

/** The words of each element of one style; a footnote's mark is an empty <sup>, and is left out. */
function styledIn(root: HTMLElement, style: StyleName): string[] {
  const all = Array.from(root.querySelectorAll(style));
  return all.filter((el) => !el.hasAttribute('data-mark')).map((el) => el.textContent ?? '');
}

/** Which way the reader lays the book out, going by the app's own rule. */
function dirOf(text: PdfText): 'rtl' | 'ltr' {
  const sections = text.sections.map((section) => ({ ...section }));
  const book: FlowBook = { kind: 'flow', title: '', author: '', sections, toc: [], words: text.words };
  giveDirections(book);
  return book.dir ?? 'ltr';
}

export function readingOf(text: PdfText): Read {
  const read: Read = {
    sections: [],
    chapters: text.sections.map((section) => section.title),
    toc: text.toc.map((entry) => [entry.title, entry.level]),
    marks: [],
    styles: { b: [], i: [], code: [], sup: [], sub: [] },
    readable: text.readable,
    plain: text.plain,
    dir: dirOf(text),
  };
  for (const section of text.sections) {
    const root = new DOMParser().parseFromString(section.html, 'text/html').body;
    const blocks = collectBlocks(root).map((el) => ({
      kind: kindOf(el), text: el.textContent ?? '', quoted: !!el.closest('blockquote'),
    }));
    read.sections.push(blocks);
    for (const sup of Array.from(root.querySelectorAll('sup[data-mark]'))) read.marks.push(sup.getAttribute('data-mark')!);
    // Code set as a block is in <pre>, so <code> here is only code in a line.
    for (const style of STYLES) read.styles[style].push(...styledIn(root, style));
  }
  return read;
}

/* Showing a difference */

/** How much of a text a failure shows. */
const SHOWN = 70;

/** A text from a little before `from`, short enough for one line. */
function snippet(text: string, from: number): string {
  const start = Math.max(0, from - 20);
  const cut = text.slice(start, start + SHOWN);
  const before = start > 0 ? '…' : '';
  const after = start + SHOWN < text.length ? '…' : '';
  return JSON.stringify(before + cut + after);
}

function firstDifference(a: string, b: string): number {
  let at = 0;
  while (at < a.length && a[at] === b[at]) at++;
  return at;
}

/** One line saying how two lists differ, or nothing when they're the same. */
export function compareLists(name: string, wanted: string[], got: string[]): string[] {
  let at = 0;
  while (at < wanted.length && wanted[at] === got[at]) at++;
  if (at === wanted.length && at === got.length) return [];
  const counts = `${name}: wanted ${wanted.length}, got ${got.length}`;
  if (at === got.length) return [`${counts}; no. ${at + 1} is missing: ${snippet(wanted[at], 0)}`];
  if (at === wanted.length) return [`${counts}; no. ${at + 1} is extra: ${snippet(got[at], 0)}`];
  const from = firstDifference(wanted[at], got[at]);
  return [`${counts}; no. ${at + 1} wanted ${snippet(wanted[at], from)} got ${snippet(got[at], from)}`];
}

/* The checks */

const textsOf = (read: Read, is: (block: ReadBlock) => boolean) => read.sections.flat().filter(is).map((block) => block.text);
const ofKind = (read: Read, kind: Kind) => textsOf(read, (block) => block.kind === kind);

const tocLines = (toc: Array<[string, number]>) => toc.map(([title, level]) => `${level} ${title}`);

function checkLists(expect: Expect, read: Read): string[] {
  let toc: string[] | undefined;
  if (expect.toc) toc = tocLines(expect.toc);
  const lists: Array<[name: string, wanted: string[] | undefined, got: () => string[]]> = [
    ['paragraphs', expect.paragraphs, () => ofKind(read, 'paragraph')],
    ['quotes', expect.quotes, () => textsOf(read, (block) => block.quoted)],
    ['headings', expect.headings, () => ofKind(read, 'heading')],
    ['items', expect.items, () => ofKind(read, 'item')],
    ['notes', expect.notes, () => ofKind(read, 'note')],
    ['marks', expect.marks, () => read.marks],
    ['code', expect.code, () => ofKind(read, 'code')],
    ['chapters', expect.chapters, () => read.chapters],
    ['toc', toc, () => tocLines(read.toc)],
  ];
  for (const style of STYLES) lists.push([`<${style}>`, expect.styles?.[style], () => read.styles[style]]);

  const fails: string[] = [];
  for (const [name, wanted, got] of lists) {
    if (wanted) fails.push(...compareLists(name, wanted, got()));
  }
  return fails;
}

function checkIncluded(expect: Expect, read: Read): string[] {
  const got = new Set(ofKind(read, 'paragraph'));
  const missing = (expect.paragraphsInclude ?? []).filter((wanted) => !got.has(wanted));
  return missing.map((wanted) => `paragraph not found: ${snippet(wanted, 0)}`);
}

function checkFigures(expect: Expect, read: Read): string[] {
  if (!expect.figures) return [];
  const figures = ofKind(read, 'figure');
  const fails: string[] = [];
  if (figures.length !== expect.figures.count) fails.push(`figures: wanted ${expect.figures.count}, got ${figures.length}`);
  if (expect.figures.captions) fails.push(...compareLists('captions', expect.figures.captions, figures.filter(Boolean)));
  return fails;
}

function checkNever(expect: Expect, read: Read): string[] {
  const titles = [...read.chapters, ...read.toc.map(([title]) => title)];
  const texts = [...textsOf(read, () => true), ...titles];
  const fails: string[] = [];
  for (const bad of expect.never ?? []) {
    const found = texts.find((text) => text.includes(bad));
    if (found !== undefined) fails.push(`"${bad}" must not be in the text: ${snippet(found, found.indexOf(bad))}`);
  }
  return fails;
}

function checkFlags(expect: Expect, read: Read): string[] {
  const fails: string[] = [];
  for (const name of ['readable', 'plain', 'dir'] as const) {
    if (expect[name] === undefined || expect[name] === read[name]) continue;
    fails.push(`${name}: wanted ${expect[name]}, got ${read[name]}`);
  }
  return fails;
}

/** Everything a case may ask about. One misspelt would check nothing, and pass. */
const CHECKED: Record<keyof Expect, true> = {
  paragraphs: true, paragraphsInclude: true, quotes: true, headings: true, items: true, notes: true, marks: true,
  code: true, figures: true, chapters: true, toc: true, never: true, readable: true, plain: true, styles: true, dir: true,
};

function checkNames(expect: Expect): string[] {
  const unknown = Object.keys(expect).filter((name) => !Object.hasOwn(CHECKED, name));
  const styles = Object.keys(expect.styles ?? {}).filter((name) => !STYLES.includes(name as StyleName));
  unknown.push(...styles.map((name) => `styles.${name}`));
  const figures = Object.keys(expect.figures ?? {}).filter((name) => name !== 'count' && name !== 'captions');
  unknown.push(...figures.map((name) => `figures.${name}`));
  return unknown.map((name) => `the case asks about "${name}", which nothing checks`);
}

/** What the case itself asks for. */
export function checkExpect(expect: Expect, read: Read): string[] {
  return [
    ...checkNames(expect),
    ...checkFlags(expect, read),
    ...checkLists(expect, read),
    ...checkIncluded(expect, read),
    ...checkFigures(expect, read),
    ...checkNever(expect, read),
  ];
}

/* The checks every case gets */

/**
 * The reader cuts each chapter into as many blocks as there are places for, and counts as many
 * characters in each: a place in a block is a character of it.
 */
export function checkBlocks(places: Places, read: Read): string[] {
  const fails: string[] = [];
  if (read.sections.length !== places.length) fails.push(`chapters: ${read.sections.length} written, ${places.length} with places`);
  read.sections.forEach((blocks, i) => {
    const kept = places[i]?.length ?? 0;
    if (blocks.length !== kept) {
      fails.push(`chapter ${i + 1}: the reader cuts ${blocks.length} blocks, there are ${kept} places`);
      return;
    }
    const off = blocks.findIndex((block, b) => block.text.length !== places[i][b].length);
    if (off < 0) return;
    const [got, wanted] = [blocks[off].text.length, places[i][off].length];
    fails.push(`chapter ${i + 1} block ${off + 1}: the reader counts ${got} characters, its place ${wanted}`);
  });
  return fails;
}

const same = (a: Position, b: Position) => a.section === b.section && a.block === b.block && a.offset === b.offset;
const shown = (pos: Position) => `${pos.section}/${pos.block}/${pos.offset}`;

/** A place kept by its page comes back as itself: at each block's start, middle and last letter. */
export function checkRoundTrip(places: Places): string[] {
  const lost: string[] = [];
  places.forEach((blocks, section) => blocks.forEach(({ length }, block) => {
    const offsets = new Set([0, Math.floor(length / 2), Math.max(0, length - 1)]);
    for (const offset of offsets) {
      const pos = { section, block, offset };
      const back = fromPage(places, toPage(places, pos));
      if (!same(pos, back)) lost.push(`${shown(pos)} came back as ${shown(back)}`);
    }
  }));
  if (!lost.length) return [];
  return [`places: ${lost.length} don't come back, first ${lost[0]} (chapter/block/letter)`];
}

/** Every failed check on one read PDF. */
export function grade(expect: Expect, text: PdfText): string[] {
  const read = readingOf(text);
  return [...checkExpect(expect, read), ...checkBlocks(text.places, read), ...checkRoundTrip(text.places)];
}
