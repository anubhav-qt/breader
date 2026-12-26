import { useSyncExternalStore } from 'react';
import { ENDING, HONORIFICS } from '@breader/shared/honorifics';
import { endedSaid, withNamesSaid } from '@breader/shared/japanese-names';
import { SAY_AS } from '@breader/shared/limits';
import type { Lang } from '@breader/shared/voices';
import { cutText } from '../../../lib/cutText';
import { saidAs, type Reading } from '../../../books/furigana';
import { UNSPACED } from '../../../lib/words';
import { readSetting, writeSetting } from '../settings';

/*
 * Words said the reader's way. Pick some text while a voice reads and say how it should sound
 * (chrome/SayAs.tsx): from then on every voice says it that way, in every book. Kept with the
 * reader settings, so the list follows the reader to their other browsers and nobody else hears it.
 *
 * A name's ending is kept with its hyphen ("-san"): it's found after any name, and nowhere else.
 */

const NAME = 'sayAs';

/** The same words however they're typed: lower case, one kind of apostrophe and of hyphen, single spaces. */
export const normal = (text: string) => text.normalize('NFC').toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[\u2010\u2011]/g, '-').replace(/\s+/g, ' ').trim();

/** Whether what's kept is a name's ending: no other word starts with a hyphen. */
const isEnding = (key: string) => key.startsWith('-');

type Table = Record<string, string>;

let table: Table = {};
let find: RegExp | null = null;
const subs = new Set<() => void>();

/** A word on its own, not part of a longer one. Japanese has no spaces to tell by, so there it's found anywhere. */
const BEFORE = '(?<![\\p{L}\\p{N}\\p{M}])';
const AFTER = '(?![\\p{L}\\p{N}\\p{M}])';
/** Right after a name's last letter, where an ending stands. */
const AFTER_NAME = '(?<=\\p{L})';
/** Not after a name and its hyphen: "san" there is an ending, another word than one on its own. */
const NOT_ENDING = '(?<!\\p{L}[-\\u2010\\u2011])';
function alone(letters: string[], pattern: string): string {
  let out = pattern;
  if (!UNSPACED.test(letters[0])) out = BEFORE + out;
  if (!UNSPACED.test(letters[letters.length - 1])) out += AFTER;
  return out;
}

/** Finds one letter of what's kept, however the book writes it. */
function letter(c: string): string {
  if (c === "'") return "['‘’ʼ]";
  if (c === '-') return '[-\\u2010\\u2011]';
  if (c === ' ') return '\\s+';
  return c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Finds something kept, wherever the book has it. */
function finds(key: string): string {
  const letters = [...key];
  const pattern = letters.map(letter).join('');
  if (isEnding(key)) return AFTER_NAME + pattern + AFTER;
  if (Object.keys(HONORIFICS).includes(key)) return NOT_ENDING + alone(letters, pattern);
  return alone(letters, pattern);
}

function load() {
  const saved = readSetting(NAME);
  table = {};
  if (saved && typeof saved === 'object') {
    // Some were kept before a look-alike hyphen counted as the plain one.
    for (const [key, say] of Object.entries(saved as Table)) table[normal(key)] = say;
  }
  // Longest first, so "Mr Darcy" wins over "Darcy".
  const keys = Object.keys(table).sort((a, b) => b.length - a.length);
  find = keys.length ? new RegExp(keys.map(finds).join('|'), 'giu') : null;
  subs.forEach((f) => f());
}
if (typeof window !== 'undefined') {
  load();
  window.addEventListener('breader:settings', load);
  window.addEventListener('storage', load);
}

/** How the reader says this, if they said. */
export const sayAsFor = (text: string): string | undefined => table[normal(text)];

/** How this is said till the reader changes it: a name's ending in an English book has a way of its own. */
export function saidAtFirst(text: string, lang: Lang): string {
  const key = normal(text);
  if (!isEnding(key)) return text;
  const ending = key.slice(1);
  if (lang !== 'en') return ending;
  return HONORIFICS[ending] ?? ending;
}

export const useSayAs = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => table);

/** Keeps how to say some text; nothing, or how it's said at first, forgets it. The oldest go past the limit. */
export function setSayAs(text: string, say: string, atFirst = text) {
  const key = normal(text);
  const value = cutText(say.replace(/\s+/g, ' ').trim(), SAY_AS.sayChars);
  if (!key) return;
  const next = { ...table };
  delete next[key];
  if (value && normal(value) !== normal(atFirst)) next[key] = value;
  const keys = Object.keys(next);
  for (const k of keys.slice(0, Math.max(0, keys.length - SAY_AS.most))) delete next[k];
  writeSetting(NAME, next);
}

/** A stretch of the text said differently, and how many letters' time the new way takes. */
export interface Swap { start: number; end: number; len: number }

/** An ending comes next, so what's before it is a name. */
const ENDS_NAME = new RegExp(`^${ENDING}(?!\\p{L})`, 'iu');

/**
 * The reader's own way as it's given to a voice: with no hyphen before it, which may be said aloud, and
 * in small letters where an English voice would take it for a name to spell out.
 */
export function ownWay(typed: string, lang: Lang): string {
  const say = typed.replace(/^[-\u2010\u2011\s]+/, '');
  if (lang === 'en' && withNamesSaid(say) !== say) return say.toLowerCase();
  return say;
}

/** Where the reader's own words stand in a text, and how they said to say them. */
function asked(text: string, lang: Lang): Reading[] {
  const out: Reading[] = [];
  if (!find) return out;
  for (const m of text.matchAll(find)) {
    const key = normal(m[0]);
    let say = ownWay(table[key] ?? '', lang);
    if (!say) continue;
    // A space where its hyphen was.
    if (isEnding(key)) say = ` ${say}`;
    // Any capital before an ending makes a name of it.
    if (ENDS_NAME.test(text.slice(m.index + m[0].length))) say = say.toLowerCase();
    out.push({ start: m.index, end: m.index + m[0].length, say });
  }
  return out;
}

/** The word right before something. */
const LAST_WORD = /\p{L}[\p{L}\p{M}]*$/u;

/**
 * The names before endings the reader changed, as an English voice should be given them. Their hyphen
 * goes with the ending, and without it the voice can't tell a name such as "Ike" from an English word.
 */
function namesBefore(text: string, own: Reading[]): Reading[] {
  const out: Reading[] = [];
  for (const { start: end } of own) {
    // Only an ending has a word right before it, with no space.
    const name = text.slice(0, end).match(LAST_WORD)?.[0];
    const changed = own.some((o) => o.end === end);
    if (name && !changed) out.push({ start: end - name.length, end, say: endedSaid(name) });
  }
  return out;
}

/**
 * The text as a voice of this language should say it, and where the reader changed it. `readings` are
 * the book's own, over its words: they take as long to say as the word they stand over, and the
 * reader's win.
 */
export function respell(text: string, lang: Lang, readings: Reading[] = []): { said: string; swaps: Swap[] } {
  let own = asked(text, lang);
  if (lang === 'en') own = [...own, ...namesBefore(text, own)];
  const rest = readings.filter((r) => !own.some((o) => o.start < r.end && r.start < o.end));
  const swaps = own.map(({ start, end, say }) => ({ start, end, len: say.length }));
  return { said: saidAs(text, [...own, ...rest]), swaps };
}
