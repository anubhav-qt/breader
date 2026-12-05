import type { MangaGuess } from '@breader/shared';
import model from './kinds.json';

/*
 * A guess at how a site series of no known kind reads: manga, a page at a time, or a long strip (a
 * manhwa or a manhua; the reader treats both the same). Its weights are learned from series whose
 * site names their kind (ai/kinds/train.py, kinds.json): what the site says of it gives a lean, and
 * the pages of its first chapter, when looked at, one more. Under GUESS_BAR sure it stays unknown.
 */

/** How sure a guess must be to be given: at 0.95, 99% of guesses were right on sites the model never saw. */
export const GUESS_BAR = 0.95;

/** What a site says of a series, as Suwayomi has it. */
export interface Said {
  title: string;
  author: string | null;
  artist: string | null;
  genres: string[];
  description: string | null;
}

interface Field {
  tokens: string[];
  idf: number[];
  weights: number[];
}

interface Model {
  intercept: number;
  fields: Record<'title' | 'people' | 'tags' | 'desc', Field>;
}

/** Each field's features, by token: its idf and its weight. */
type Table = Map<string, { idf: number; weight: number }>;

function tableOf(field: Field): Table {
  const out: Table = new Map();
  for (let i = 0; i < field.tokens.length; i += 1) {
    out.set(field.tokens[i], { idf: field.idf[i], weight: field.weights[i] });
  }
  return out;
}

const weights = model as Model;
const tables = {
  title: tableOf(weights.fields.title),
  people: tableOf(weights.fields.people),
  tags: tableOf(weights.fields.tags),
  desc: tableOf(weights.fields.desc),
};

const WORD = /[\p{L}\p{N}]+/gu;

/** As train.py splits them: NFKC, lower case, runs of letters and digits. */
function words(text: string): string[] {
  return text.normalize('NFKC').toLowerCase().match(WORD) ?? [];
}

/** Each word's pieces of 2, 3 and 4 letters, a space either side of it. */
function grams(text: string): string[] {
  const out: string[] = [];
  for (const word of words(text)) {
    const letters = Array.from(` ${word} `);
    for (const n of [2, 3, 4]) {
      for (let i = 0; i + n <= letters.length; i += 1) out.push(letters.slice(i, i + n).join(''));
    }
  }
  return out;
}

function tagTokens(tags: string[]): string[] {
  const out: string[] = [];
  for (const tag of tags) {
    const ws = words(tag);
    if (ws.length > 0) out.push(`t:${ws.join(' ')}`);
  }
  return out;
}

/** Its words, and each two side by side. */
function descTokens(text: string): string[] {
  const ws = words(text);
  const out = [...ws];
  for (let i = 0; i + 1 < ws.length; i += 1) out.push(`${ws[i]} ${ws[i + 1]}`);
  return out;
}

/** One field's part of the lean, as sklearn's TF-IDF (sublinear, l2) and its weights make it. */
function fieldLean(tokens: string[], table: Table): number {
  const counts = new Map<string, number>();
  for (const t of tokens) {
    if (!table.has(t)) continue;
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  let sum = 0;
  let squares = 0;
  for (const [t, n] of counts) {
    const f = table.get(t);
    if (!f) continue;
    const x = (1 + Math.log(n)) * f.idf;
    squares += x * x;
    sum += x * f.weight;
  }
  if (squares === 0) return 0;
  return sum / Math.sqrt(squares);
}

/** How far what's said leans to a strip, as log odds: above 0 a strip, below manga. */
export function saidLean(s: Said): number {
  const people: string[] = [];
  if (s.author) people.push(s.author);
  if (s.artist) people.push(s.artist);
  let lean = weights.intercept;
  lean += fieldLean(grams(s.title), tables.title);
  lean += fieldLean(grams(people.join(' ')), tables.people);
  lean += fieldLean(tagTokens(s.genres), tables.tags);
  lean += fieldLean(descTokens(s.description ?? ''), tables.desc);
  return lean;
}

/** A page looked at: its size, and how much of it is in colour (0 to 1). */
export interface PageLook {
  width: number;
  height: number;
  colour: number;
}

/** Taller than this for its width, a page is part of a strip: no manga page measured was over 2. */
const STRIP_TALL = 2.2;
/** Less of a page in colour than this, it's black and white. */
const GREY = 0.03;

/**
 * How far some pages from the middle of a series' first chapter lean to a strip, as log odds.
 * Measured on 90 series of known kind (ai/kinds/pages.py, 2026-12-05): a page this tall, 21
 * strips and no manga; most pages black and white, 3 strips and 40 manga; else 21 strips and 5
 * manga. Each is (strips + 1) / (manga + 1). None looked at leans nowhere.
 */
export function pagesLean(pages: PageLook[]): number {
  if (pages.length === 0) return 0;
  for (const p of pages) {
    if (p.width > 0 && p.height / p.width >= STRIP_TALL) return Math.log(22 / 1);
  }
  let grey = 0;
  for (const p of pages) {
    if (p.colour < GREY) grey += 1;
  }
  if (grey * 2 >= pages.length) return Math.log(4 / 41);
  return Math.log(22 / 6);
}

/** The guess from a lean, or none when it isn't GUESS_BAR sure. */
export function guessOf(lean: number): MangaGuess | null {
  const strip = 1 / (1 + Math.exp(-lean));
  if (strip >= GUESS_BAR) return 'strip';
  if (1 - strip >= GUESS_BAR) return 'manga';
  return null;
}
