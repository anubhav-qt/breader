import type { FlowBook } from './types';

/*
 * Which way a book's words run. Files often don't say, or say it only in the styles set aside as a
 * book is opened (sanitize.ts), so its letters count too: Arabic, Hebrew and the like.
 */

/** How much of a chapter's markup is looked at. */
const LOOKED_AT = 20_000;
const LEFTWARD = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/gu;

/**
 * Whether a chapter reads right to left: its file says so, or most of its letters do. In a book
 * whose pages turn that way a fifth of them is enough, but not none: Japanese books turn so too,
 * and their lines run left to right here.
 */
export function readsLeftward(html: string, said?: string, turnsLeftward = false): boolean {
  if (said === 'rtl') return true;
  const words = html.slice(0, LOOKED_AT).replace(/<[^>]*>|&\w+;/g, ' ');
  const leftward = words.match(LEFTWARD)?.length ?? 0;
  const letters = words.match(/\p{L}/gu)?.length ?? 0;
  const enough = turnsLeftward ? 0.2 : 0.5;
  return leftward > letters * enough;
}

/** Gives each chapter its direction, and the book the one most of its words have. */
export function giveDirections(book: FlowBook) {
  let leftward = 0;
  for (const section of book.sections) {
    section.dir = readsLeftward(section.html, section.dir, book.turnsLeftward) ? 'rtl' : undefined;
    if (section.dir) leftward += section.words;
  }
  if (leftward > book.words / 2) book.dir = 'rtl';
}
