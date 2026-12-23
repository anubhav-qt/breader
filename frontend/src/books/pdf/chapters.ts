import type { Block } from './blocks';
import { CHAPTER } from './paragraphs';
import { lastWhere } from './last';

/*
 * Where a PDF's chapters start: where its outline says, or else at the headings that look like
 * chapters', by their words ("Chapter 3") or by their size.
 */

/** An outline's entry: its page, and how far down it, when it says. */
export interface OutlineItem {
  title: string;
  page: number;
  y: number | null;
  level: number;
}

/** A heading to go to: a chapter's, or one inside a chapter. */
export interface Start {
  block: number;
  title: string;
  level: number;
}

export interface Chapters {
  /** The blocks chapters start at, in order. */
  starts: Start[];
  /** Everything a contents list names, in order. */
  toc: Start[];
}

/** A chapter longer than this, in words, whose outline has chapters inside it, starts at each of those too. */
const LONG = 25_000;
/** Fewer words than this over the first of those are only the chapter's name: it starts with them. */
const NAME_ONLY = 150;
/** Fewer words than this between two chapters say they're a list of names, not chapters. */
const FEWEST = 40;

const wordCount = (text: string) => text.split(/\s+/).length;
/** Its letters and digits alone, small, with no number before them. */
const bare = (text: string) => text.toLowerCase().replace(/^\s*(?:chapter\s+)?[\divxlc]+[.:)\s]+/i, '').replace(/[^\p{L}\p{N}]/gu, '');

/** The block an outline's entry points at. */
function blockFor(item: OutlineItem, blocks: Block[], from: number): number {
  let first = from;
  while (first < blocks.length && blocks[first].page < item.page) first++;
  const wanted = bare(item.title);
  let below = -1;
  for (let i = first; i < blocks.length && blocks[i].page === item.page; i++) {
    const block = blocks[i];
    if (block.kind === 'heading') {
      const own = bare(block.text);
      if (own && wanted && (own.includes(wanted) || wanted.includes(own))) return i;
    }
    const near = item.y === null || block.y >= item.y - 24;
    if (below < 0 && near && block.kind !== 'note') below = i;
  }
  if (below >= 0) return below;
  return Math.min(first, blocks.length - 1);
}

/** A number or a "Chapter 3" standing over the chapter's own name is one heading with it. */
const isNumber = (text: string) => /^(?:\d{1,3}|[IVXLC]{1,7})\.?$/.test(text) || (CHAPTER.test(text) && wordCount(text) <= 3);

function withName(blocks: Block[], at: number): string {
  const { text } = blocks[at];
  const next = blocks[at + 1];
  if (!isNumber(text) || next?.kind !== 'heading' || next.page !== blocks[at].page || isNumber(next.text)) return text;
  // A line broken in a word is the chapter's first, set big.
  if (next.text.endsWith('-')) return text;
  const joint = /^\d|^[IVXLC]+\.?$/.test(text) ? '. ' : ': ';
  return text.replace(/\.$/, '') + joint + next.text;
}

/** The first of the headings right over a block, which belong to the chapter that starts at it. */
function headsOver(blocks: Block[], at: number): number {
  let first = at;
  while (first > 0 && blocks[first - 1].kind === 'heading' && blocks[first - 1].page === blocks[at].page && isNumber(blocks[first - 1].text)) first--;
  return first;
}

function fromOutline(outline: OutlineItem[], blocks: Block[], wordsTo: number[]): Chapters | null {
  if (!blocks.length) return null;
  const top = Math.min(...outline.map((item) => item.level));
  const toc: Start[] = [];
  let from = 0;
  for (const item of outline) {
    if (!item.title) continue;
    // Entries go on down the book; one that points back is looked for from the start.
    if (blocks[from] && item.page < blocks[from].page) from = 0;
    const at = blockFor(item, blocks, from);
    from = at;
    toc.push({ block: headsOver(blocks, at), title: item.title, level: item.level - top });
  }
  if (toc.length < 2) return null;
  // A book's own name over all its chapters isn't one of them.
  const tops = toc.filter((t) => t.level === 0);
  if (tops.length === 1 && toc.length > 2) {
    const inside = toc.filter((t) => t.level > 0).map((t) => ({ ...t, level: t.level - 1 }));
    return cutLong(inside, wordsTo);
  }
  return cutLong(toc, wordsTo);
}

/** Chapters, with a long one's own chapters starting apart. */
function cutLong(toc: Start[], wordsTo: number[]): Chapters {
  const starts: Start[] = [];
  toc.forEach((item, i) => {
    if (item.level === 0) starts.push(item);
    if (item.level !== 1) return;
    const parent = lastWhere(toc.slice(0, i), (t) => t.level === 0);
    const next = toc.slice(i).find((t) => t.level === 0);
    const words = (wordsTo[next?.block ?? wordsTo.length - 1] ?? 0) - (wordsTo[parent?.block ?? 0] ?? 0);
    const before = starts[starts.length - 1]?.block ?? 0;
    if (words > LONG && wordsTo[item.block] - wordsTo[before] > NAME_ONLY) starts.push(item);
  });
  return { starts, toc };
}

/** Headings that look like chapters': named so, or the biggest there are, mostly at the top of a page. */
function chapterHeads(blocks: Block[]): number[] {
  const heads = blocks.flatMap((b, i) => (b.kind === 'heading' ? [i] : []));
  const named = heads.filter((i) => CHAPTER.test(blocks[i].text) && wordCount(blocks[i].text) <= 12);
  if (named.length >= 3) return named;
  const atTop = (i: number) => i === 0 || blocks[i - 1].page < blocks[i].page || blocks[i - 1].kind === 'heading';
  const sizes = [...new Set(heads.map((i) => Math.round(blocks[i].scale * 10)))].sort((a, b) => b - a);
  for (const size of sizes) {
    if (size < 11) break;
    const own = heads.filter((i) => Math.round(blocks[i].scale * 10) === size);
    if (own.length >= 3 && own.filter(atTop).length > own.length * 0.6) return own;
  }
  return [];
}

/** Someone shouting in capitals is set as a heading is, but nobody looks for it in a contents list. */
const isSaid = (text: string) => /^["“”'‘«„]|!["”’»]?$/.test(text);

function fromHeadings(blocks: Block[], wordsTo: number[]): Chapters {
  // Right under another on its page, it's that one's name. After a contents page's last, it's the chapter.
  const found = chapterHeads(blocks).filter((i, n, all) => i !== all[n - 1] + 1 || blocks[i].page !== blocks[i - 1].page);
  const total = wordsTo[wordsTo.length - 1] ?? 0;
  const starts = found
    .filter((i, n) => (wordsTo[found[n + 1]] ?? total) - wordsTo[i] >= FEWEST)
    .map((i) => headsOver(blocks, i))
    .map((at) => ({ block: at, title: withName(blocks, at), level: 0 }));
  if (starts.length < 2) return { starts: [], toc: [] };

  // The biggest headings inside chapters are listed under them.
  const taken = new Set(starts.flatMap(({ block }) => [block, block + 1]));
  const inside = blocks.flatMap((b, i) => (b.kind === 'heading' && !taken.has(i) && i > starts[0].block ? [i] : []));
  const biggest = Math.max(...inside.map((i) => blocks[i].scale));
  const listed = inside.filter((i) => blocks[i].scale > biggest * 0.95 && wordCount(blocks[i].text) <= 16 && !isSaid(blocks[i].text));
  const toc = [...starts, ...listed.map((i) => ({ block: i, title: blocks[i].text, level: 1 }))];
  return { starts, toc: toc.sort((a, b) => a.block - b.block) };
}

/** `wordsTo[i]` is how many words come before block i, with the whole book's at its end. */
export function chaptersIn(blocks: Block[], outline: OutlineItem[], wordsTo: number[]): Chapters {
  return fromOutline(outline, blocks, wordsTo) ?? fromHeadings(blocks, wordsTo);
}
