import type { Position } from '../types';
import type { Piece } from './text';
import { lastWhere } from './last';

/*
 * Where a PDF's words are, both ways: in its chapters as they're read here, and on its pages. A
 * place is kept by its page, as it always was (a page, which of the paragraphs on it, how far into
 * that), so it holds when the way chapters and paragraphs are found gets better, and in an older app.
 */

/** Where one of a chapter's blocks is on the pages: its words, or a figure's page. */
export interface BlockPlace {
  pieces: Piece[];
  /** The page it starts on, from 0. */
  page: number;
  words: number;
  /** How many characters its text has. */
  length: number;
}

/** Each chapter's blocks. */
export type Places = BlockPlace[][];

/** A block that has words on a page, and its first character there. */
export interface OnPage {
  section: number;
  block: number;
  start: number;
}

const kept = new WeakMap<Places, OnPage[][]>();

/** What's on each page, in reading order. */
export function onPages(places: Places): OnPage[][] {
  const known = kept.get(places);
  if (known) return known;
  const pages: OnPage[][] = [];
  const add = (page: number, at: OnPage) => {
    pages[page] ??= [];
    const last = pages[page][pages[page].length - 1];
    if (last?.section === at.section && last.block === at.block) return;
    pages[page].push(at);
  };
  places.forEach((blocks, section) => blocks.forEach(({ pieces, page }, block) => {
    if (!pieces.length) add(page, { section, block, start: 0 });
    // Code's first line may be set in: the spaces before its first word are its start.
    pieces.forEach((piece, i) => add(piece.page, { section, block, start: i === 0 ? 0 : piece.start }));
  }));
  for (let i = 0; i < pages.length; i++) pages[i] ??= [];
  kept.set(places, pages);
  return pages;
}

/** Each page's first block; for a page with nothing on it, the next one's, or the book's last. */
export function firstOnPages(places: Places): Array<[number, number]> {
  const lastSection = places.length - 1;
  let next: [number, number] = [lastSection, (places[lastSection]?.length ?? 0) - 1];
  const out: Array<[number, number]> = [];
  for (const there of [...onPages(places)].reverse()) {
    if (there.length) next = [there[0].section, there[0].block];
    out.unshift(next);
  }
  return out;
}

/** The page a place in a chapter is on. */
export function pageAt(places: Places, pos: Position): number {
  const block = places[pos.section]?.[pos.block];
  if (!block) return places[pos.section]?.[0]?.page ?? 0;
  const piece = lastWhere(block.pieces, (p) => p.start <= pos.offset);
  return piece?.page ?? block.page;
}

/** A place in a chapter, as it's kept: by its page. */
export function toPage(places: Places, pos: Position): Position {
  const page = pageAt(places, pos);
  const there = onPages(places)[page] ?? [];
  const block = there.findIndex((at) => at.section === pos.section && at.block === pos.block);
  if (block < 0) return { section: page, block: 0, offset: 0 };
  return { section: page, block, offset: Math.max(0, pos.offset - there[block].start) };
}

/** A place kept by its page, in the chapter it's in now. */
export function fromPage(places: Places, pos: Position): Position {
  const pages = onPages(places);
  // A page with no words, or one past the end, is the next there is, or the last.
  let page = Math.max(0, pos.section);
  while (page < pages.length && !pages[page].length) page++;
  const there = pages[page];
  if (!there) {
    const section = Math.max(0, places.length - 1);
    return { section, block: Math.max(0, (places[section]?.length ?? 1) - 1), offset: 0 };
  }
  if (page !== pos.section || !there[pos.block]) return { section: there[0].section, block: there[0].block, offset: there[0].start };
  const at = there[pos.block];
  return { section: at.section, block: at.block, offset: at.start + pos.offset };
}

/** How many words come before each of a book's blocks, with the whole book's after the last. */
interface Counts {
  before: number[][];
  total: number;
}

const counted = new WeakMap<Places, Counts>();

function countsOf(places: Places): Counts {
  const known = counted.get(places);
  if (known) return known;
  let total = 0;
  const before = places.map((blocks) => blocks.map((block) => {
    const at = total;
    total += block.words;
    return at;
  }));
  const counts = { before, total };
  counted.set(places, counts);
  return counts;
}

/** How many words come before a place in a chapter. */
export function wordsBefore(places: Places, pos: Position): number {
  const { before, total } = countsOf(places);
  const block = places[pos.section]?.[pos.block];
  if (!block) return before[pos.section]?.[0] ?? total;
  const share = block.length ? Math.min(1, pos.offset / block.length) : 0;
  return before[pos.section][pos.block] + block.words * share;
}

/** How far through the book a place in a chapter is, 0 to 1. */
export const progressAt = (places: Places, pos: Position) => wordsBefore(places, pos) / Math.max(1, countsOf(places).total);

/** The place a share of the way through the book. */
export function placeAt(places: Places, progress: number): Position {
  const { before, total } = countsOf(places);
  const wanted = progress * total;
  let found: Position = { section: 0, block: 0, offset: 0 };
  before.forEach((blocks, section) => blocks.forEach((words, block) => {
    if (words <= wanted) found = { section, block, offset: 0 };
  }));
  return found;
}
