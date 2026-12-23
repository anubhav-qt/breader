import type { PDFDocumentProxy } from 'pdfjs-dist';
import { countWords } from '../../lib/format';
import { escapeHtml } from '../escape';
import type { Section, TocItem } from '../types';
import { blocksOf, type Block, type Blocks } from './blocks';
import { chaptersIn, type OutlineItem, type Start } from './chapters';
import type { Box } from './page';
import type { BlockPlace, Places } from './places';
import type { Mark, Styled } from './text';
import { lastIndexWhere } from './last';

/*
 * A PDF as chapters of paragraphs, as an EPUB is: its blocks written as HTML, cut where its chapters
 * start. Notes go to their chapter's end, and pictures, tables and formulas stay pictures of the
 * page, drawn as they're needed (`cuts`).
 */

/** A part of a page to show as a picture. */
export interface Cut {
  page: number;
  /** On the page with its words upright: a table set sideways is turned. */
  box: Box;
  /** Quarter turns that takes. */
  turn: number;
  /** A photo keeps its colours in a dark theme; a drawing, a table or a formula turns with the page. */
  photo: boolean;
}

export interface PdfText {
  sections: Section[];
  toc: TocItem[];
  words: number;
  places: Places;
  cuts: Cut[];
  /** There are words enough to read, and what they are can be told. Else it's only pages. */
  readable: boolean;
  /** It reads best as text. A scan's words are a program's guess, and slides are made to be seen: those open as printed. */
  plain: boolean;
}

/**
 * Raised whenever the way a PDF is read changes: those read before on a device are read again
 * (keep.ts), and the marker moves its marks onto the new text (ai/tools/reread.ts).
 */
export const READING = 1;

/** A chapter this long, in words, is cut in two at a paragraph: a page has only so much room for one. */
const LONGEST = 25_000;
/** Its letters aren't told more often than this: a font that hides them. */
const MOST_UNKNOWN = 0.05;
/** With this many letters a page a book is one of words, whatever else is on its pages. */
const MANY_LETTERS = 200;

/* Words */

const TAGS: Record<Styled['style'], string> = { bold: 'b', italic: 'i', code: 'code', raised: 'sup', lowered: 'sub' };

/** Text with its styles as tags, and its notes' marks as numbers that aren't part of it. */
function styled(text: string, styles: Styled[], marks: Mark[], link: (mark: Mark) => string | null): string {
  const cuts = new Set([0, text.length]);
  for (const s of styles) cuts.add(s.start).add(s.end);
  for (const m of marks) cuts.add(m.at);
  const at = [...cuts].sort((a, b) => a - b);
  let html = '';
  at.forEach((start, i) => {
    for (const mark of marks.filter((m) => m.at === start)) html += markHtml(mark, link(mark));
    const end = at[i + 1];
    if (end === undefined) return;
    const own = styles.filter((s) => s.start <= start && s.end >= end).map((s) => TAGS[s.style]);
    html += own.map((tag) => `<${tag}>`).join('') + escapeHtml(text.slice(start, end)) + own.reverse().map((tag) => `</${tag}>`).join('');
  });
  return html;
}

/** A note's number, drawn from an attribute (reader.css), so the voice never says it and no letter's place moves. */
function markHtml(mark: Mark, href: string | null): string {
  const sup = `<sup data-mark="${escapeHtml(mark.text)}"></sup>`;
  if (!href) return sup;
  return `<a href="#" data-href="${href}">${sup}</a>`;
}

/* Blocks */

const hasWords = (block: Block | undefined) => !!block && block.text.length > 0;

/** What a figure is called for those who can't see it. */
const CALLED = { picture: 'Picture', table: 'Table', formula: 'Formula' } as const;

/** A chapter being written: its HTML, and each block's place. */
interface Writing {
  html: string;
  places: Places[number];
}

/** How wide a figure is shown, as a share of the column: as wide as it is on the page. */
const shareOf = (box: Box, width: number) => Math.min(100, Math.max(12, Math.round(((box.x1 - box.x0) / width) * 100)));

interface Context {
  section: number;
  /** How wide the book's own column is. */
  width: number;
  cuts: Cut[];
  /** Ids to go to, by block. */
  anchors: Set<Block>;
  ids: Map<Block, string>;
  /** Headings' tags, by how they're set. */
  tagOf: (block: Block) => string;
  /** The chapter's notes, by their page and number. */
  notes: Map<string, string>;
}

/** Adds a point to the list a chapter ends with so far, or starts one. */
function withPoint(html: string, point: string): string {
  const end = '</li></ul>';
  if (html.endsWith(end)) return `${html.slice(0, -'</ul>'.length)}${point}</ul>`;
  return `${html}<ul>${point}</ul>`;
}

/** Where a block is, with the words it's shown with: its own, or a figure's caption's. */
function placeOf(block: Block, words: Block | undefined): BlockPlace {
  if (!words) return { page: block.page, pieces: [], words: 0, length: 0 };
  return { page: block.page, pieces: words.pieces, words: countWords(words.text), length: words.text.length };
}

const noteKey = (page: number, number: string) => `${page} ${number}`;
const NOTE_NUMBER = /^(\d{1,3}|[*†‡§¶∗]+)[.)]?\s*/u;

function writeFigure(block: Block, caption: Block | undefined, into: Writing, { width, cuts }: Context) {
  const { kind, box } = block.figure!;
  const n = cuts.push({ page: block.page, box, turn: block.turn, photo: !!block.figure!.photo }) - 1;
  const across = Math.round(box.x1 - box.x0);
  const down = Math.round(box.y1 - box.y0);
  const image = `<img data-cut="${n}"${block.figure!.photo ? ' data-photo' : ''} alt="${CALLED[kind]}" width="${across}" height="${down}" style="width:${shareOf(box, width)}%">`;
  const words = caption ? `<figcaption>${styled(caption.text, caption.styles, caption.marks, () => null)}</figcaption>` : '';
  into.html += `<figure>${image}${words}</figure>`;
  into.places.push(placeOf(block, caption));
}

function writeWords(block: Block, into: Writing, context: Context) {
  const { anchors, ids, section, notes, tagOf } = context;
  let id = '';
  if (anchors.has(block)) {
    ids.set(block, `s${section}-p${into.places.length}`);
    id = ` id="${ids.get(block)}"`;
  }
  const body = styled(block.text, block.styles, block.marks, (mark) => notes.get(noteKey(mark.page, mark.text)) ?? null);
  const middle = block.centred ? ' data-mid' : '';
  if (block.kind === 'heading') {
    const tag = tagOf(block);
    into.html += `<${tag}${id}${middle}>${body}</${tag}>`;
  } else if (block.kind === 'code') into.html += `<pre${id}>${body}</pre>`;
  else if (block.kind === 'quote') into.html += `<blockquote><p${id}>${body}</p></blockquote>`;
  else if (block.kind === 'item' && block.bullet) into.html = withPoint(into.html, `<li${id}>${body}</li>`);
  else if (block.kind === 'item') into.html += `<p${id} data-item>${body}</p>`;
  else into.html += `<p${id}${middle}>${body}</p>`;
  into.places.push(placeOf(block, block));
}

/** Headings' tags: a chapter's own is the biggest, and those inside it go by their size. */
function headingTags(blocks: Block[], starts: Set<Block>): (block: Block) => string {
  const looks = (b: Block) => Math.round(b.scale * 20) * 2 + (b.bold ? 1 : 0);
  const inside = blocks.filter((b) => b.kind === 'heading' && !starts.has(b));
  const biggest = Math.max(0, ...inside.map(looks));
  return (block) => {
    if (starts.has(block)) return 'h1';
    return looks(block) >= biggest - 1 ? 'h3' : 'h4';
  };
}

function writeSection(blocks: Block[], context: Context): Writing {
  const out: Writing = { html: '', places: [] };
  const notes = blocks.filter((b) => b.kind === 'note');
  // Known before the words are written, so their marks can go to them.
  notes.forEach((note, i) => {
    const number = NOTE_NUMBER.exec(note.text)?.[1];
    if (number) context.notes.set(noteKey(note.page, number), `${context.section}#s${context.section}-n${i}`);
  });

  const main = blocks.filter((b) => b.kind !== 'note');
  const captions = new Set<Block>();
  main.forEach((block, i) => {
    if (captions.has(block)) return;
    if (!block.figure) {
      // A caption over its table goes in with it.
      const next = main[i + 1];
      if (block.kind === 'caption' && next?.figure && next.page === block.page && main[i + 2]?.kind !== 'caption') {
        captions.add(block);
        writeFigure(next, block, out, context);
        captions.add(next);
        return;
      }
      if (hasWords(block)) writeWords(block, out, context);
      return;
    }
    const next = main[i + 1];
    const own = next?.kind === 'caption' && next.page === block.page ? next : undefined;
    if (own) captions.add(own);
    writeFigure(block, own, out, context);
  });

  if (notes.length) {
    out.html += '<aside data-quiet>';
    notes.forEach((note, i) => {
      out.html += `<p id="s${context.section}-n${i}">${styled(note.text, note.styles, [], () => null)}</p>`;
      out.places.push(placeOf(note, note));
    });
    out.html += '</aside>';
  }
  return out;
}

/* The outline */

type OutlineNode = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>[number];

/** A PDF's own list of its chapters, with where each is. */
export async function outlineOf(doc: PDFDocumentProxy): Promise<OutlineItem[]> {
  const out: OutlineItem[] = [];
  const add = async (node: OutlineNode, level: number) => {
    const dest = typeof node.dest === 'string' ? await doc.getDestination(node.dest) : node.dest;
    const ref = dest?.[0];
    let page = -1;
    if (ref && typeof ref === 'object') page = await doc.getPageIndex(ref);
    else if (typeof ref === 'number') page = ref;
    if (page < 0 || page >= doc.numPages) return;
    out.push({ title: node.title.replace(/\s+/g, ' ').trim(), page, y: await heightOf(doc, page, dest!), level });
  };
  const walk = async (nodes: OutlineNode[], level: number) => {
    for (const node of nodes) {
      await add(node, level).catch(() => { /* it points nowhere */ });
      if (node.items?.length) await walk(node.items, level + 1);
    }
  };
  await walk(await doc.getOutline().catch(() => null) ?? [], 0);
  return out;
}

/** How far down its page a place in the outline is, when it says. */
async function heightOf(doc: PDFDocumentProxy, page: number, dest: unknown[]): Promise<number | null> {
  const how = (dest[1] as { name?: string } | undefined)?.name;
  let top: unknown = null;
  if (how === 'XYZ') top = dest[3];
  if (how === 'FitH' || how === 'FitBH') top = dest[2];
  if (typeof top !== 'number') return null;
  const view = (await doc.getPage(page + 1)).getViewport({ scale: 1 });
  return view.convertToViewportPoint(0, top)[1];
}

/* The book */

/** The blocks each section starts at: chapters, and more where one is too long. */
function cutPoints(blocks: Block[], starts: Start[], wordsTo: number[]): number[] {
  const at = [...new Set([0, ...starts.map((s) => s.block)])].sort((a, b) => a - b);
  const out: number[] = [];
  at.forEach((from, i) => {
    out.push(from);
    const to = at[i + 1] ?? blocks.length;
    let since = from;
    for (let b = from + 1; b < to; b++) {
      if (wordsTo[b] - wordsTo[since] < LONGEST || blocks[b].kind === 'figure' || blocks[b].kind === 'caption') continue;
      out.push(b);
      since = b;
    }
  });
  return out;
}

export function textFrom({ blocks, measures, letters, unknown, worded, scanned, pages, wide }: Blocks, outline: OutlineItem[], title: string): PdfText {
  const wordsTo = [0];
  for (const block of blocks) wordsTo.push(wordsTo[wordsTo.length - 1] + countWords(block.text));
  const { starts, toc } = chaptersIn(blocks, outline, wordsTo);
  const points = blocks.length ? cutPoints(blocks, starts, wordsTo) : [];

  const heads = new Set(starts.flatMap(({ block }) => {
    const next = blocks[block + 1];
    // A chapter's number and its name over the text are both its heading.
    return next?.kind === 'heading' && next.page === blocks[block].page && next.scale > 1.1 ? [blocks[block], next] : [blocks[block]];
  }));
  const tagOf = headingTags(blocks, heads);
  const anchors = new Set(toc.map((t) => blocks[t.block]));
  const ids = new Map<Block, string>();
  const cuts: Cut[] = [];

  const sections: Section[] = [];
  const places: Places = [];
  let named = title;
  points.forEach((from, section) => {
    const to = points[section + 1] ?? blocks.length;
    const context: Context = { section, width: measures.width, cuts, anchors, ids, tagOf, notes: new Map() };
    const written = writeSection(blocks.slice(from, to), context);
    // What's before the first chapter has the book's name, and the rest of one cut in two has its own.
    named = starts.find((s) => s.block === from)?.title ?? named;
    sections.push({ title: named, html: written.html, words: wordsTo[to] - wordsTo[from] });
    places.push(written.places);
  });

  const sectionOf = (block: number) => Math.max(0, lastIndexWhere(points, (p) => p <= block));
  const items: TocItem[] = toc.map((t) => {
    const section = sectionOf(t.block);
    if (points[section] === t.block) return { title: t.title, section, level: t.level };
    return { title: t.title, section, anchor: ids.get(blocks[t.block]), level: t.level };
  });
  const words = wordsTo[wordsTo.length - 1];
  const manyWords = letters > pages * MANY_LETTERS;
  const hasWords = words > 0 && (manyWords || worded >= pages / 2);
  const pictured = new Set(blocks.filter((b) => b.figure).map((b) => b.page)).size;
  const isPictureBook = !manyWords && pictured > pages / 2;
  return {
    sections,
    // One with no chapters to tell is one chapter: itself.
    toc: items.length ? items : [{ title, section: 0, level: 0 }],
    words,
    places,
    cuts,
    readable: unknown < MOST_UNKNOWN && hasWords,
    plain: !isPictureBook && scanned < worded / 2 && wide < pages / 2,
  };
}

/** Reads a whole PDF as chapters of text. `onPage` hears how many pages are done. */
export async function readPdf(doc: PDFDocumentProxy, title: string, onPage?: (done: number) => void): Promise<PdfText> {
  const [blocks, outline] = await Promise.all([blocksOf(doc, onPage), outlineOf(doc)]);
  return textFrom(blocks, outline, title);
}
