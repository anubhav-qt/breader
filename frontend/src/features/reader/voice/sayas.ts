import { useSyncExternalStore } from 'react';
import { SAY_AS } from '@breader/shared/limits';
import { cutText } from '../../../lib/cutText';
import { saidAs, type Reading } from '../../../books/furigana';
import { UNSPACED } from '../../../lib/words';
import { readSetting, writeSetting } from '../settings';

/*
 * Words said the reader's way. Pick some text while a voice reads and say how it should sound
 * (chrome/SayAs.tsx): from then on every voice says it that way, in every book. Kept with the
 * reader settings, so the list follows the reader to their other browsers and nobody else hears it.
 */

const NAME = 'sayAs';

/** The same words however they're typed: lower case, one kind of apostrophe, single spaces. */
export const normal = (text: string) => text.normalize('NFC').toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/\s+/g, ' ').trim();

type Table = Record<string, string>;

let table: Table = {};
let find: RegExp | null = null;
const subs = new Set<() => void>();

/** A word on its own, not part of a longer one. Japanese has no spaces to tell by, so there it's found anywhere. */
const BEFORE = '(?<![\\p{L}\\p{N}\\p{M}])';
const AFTER = '(?![\\p{L}\\p{N}\\p{M}])';
function alone(letters: string[], pattern: string): string {
  let out = pattern;
  if (!UNSPACED.test(letters[0])) out = BEFORE + out;
  if (!UNSPACED.test(letters[letters.length - 1])) out += AFTER;
  return out;
}

const escape = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function load() {
  const saved = readSetting(NAME);
  table = saved && typeof saved === 'object' ? { ...(saved as Table) } : {};
  // Longest first, so "Mr Darcy" wins over "Darcy".
  const keys = Object.keys(table).sort((a, b) => b.length - a.length);
  const alts = keys.map((k) => alone([...k], [...k].map((c) => (c === "'" ? "['‘’ʼ]" : c === ' ' ? '\\s+' : escape(c))).join('')));
  find = alts.length ? new RegExp(alts.join('|'), 'giu') : null;
  subs.forEach((f) => f());
}
if (typeof window !== 'undefined') {
  load();
  window.addEventListener('breader:settings', load);
  window.addEventListener('storage', load);
}

/** How the reader says this, if they said. */
export const sayAsFor = (text: string): string | undefined => table[normal(text)];

export const useSayAs = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => table);

/** Keeps how to say some text; nothing, or the text itself, forgets it. The oldest go past the limit. */
export function setSayAs(text: string, say: string) {
  const key = normal(text);
  const value = cutText(say.replace(/\s+/g, ' ').trim(), SAY_AS.sayChars);
  if (!key) return;
  const next = { ...table };
  delete next[key];
  if (value && normal(value) !== key) next[key] = value;
  const keys = Object.keys(next);
  for (const k of keys.slice(0, Math.max(0, keys.length - SAY_AS.most))) delete next[k];
  writeSetting(NAME, next);
}

/** A stretch of the text said differently, and how many letters' time the new way takes. */
export interface Swap { start: number; end: number; len: number }

/** Where the reader's own words stand in a text, and how they said to say them. */
function asked(text: string): Reading[] {
  const out: Reading[] = [];
  if (!find) return out;
  for (const m of text.matchAll(find)) {
    const say = table[normal(m[0])];
    if (say) out.push({ start: m.index, end: m.index + m[0].length, say });
  }
  return out;
}

/**
 * The text as the voice should say it, and where the reader changed it. `readings` are the book's
 * own, over its words: they take as long to say as the word they stand over, and the reader's win.
 */
export function respell(text: string, readings: Reading[] = []): { said: string; swaps: Swap[] } {
  const own = asked(text);
  const rest = readings.filter((r) => !own.some((o) => o.start < r.end && r.start < o.end));
  const swaps = own.map(({ start, end, say }) => ({ start, end, len: say.length }));
  return { said: saidAs(text, [...own, ...rest]), swaps };
}
