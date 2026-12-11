import { useSyncExternalStore } from 'react';
import { languageAskKey, type ExtensionCard, type ExtensionsAnswer } from '@breader/shared/extensions';
import { langName } from '../../lib/mangadex';
import { readLocal, writeLocal } from '../../lib/store';

/*
 * The languages picked in the Sources window (docs/extensions-plan.md, decision 8), kept on this
 * device only. They decide which of Breader's Default Sources a search asks and which sources the
 * window lists. A source for every language (MangaDex, MangaFire) is always listed and asked; one
 * for another language the library ticked as its own, or an English default, is listed greyed and
 * never asked (lookOf, sources.ts). Before a pick: English alone.
 */

const KEY = 'breader.sourceLangs.v1';

/** Store codes come in any case (pt-BR): compared in lower case. */
function keyOf(code: string): string {
  return code.toLowerCase();
}

/** Not one language: never in the dropdown, always listed and asked. */
function forEvery(code: string): boolean {
  const key = keyOf(code);
  return key === 'all' || key === 'other';
}

/** Names the MangaDex list has none for. */
const OWN_NAMES: Record<string, string> = {
  'zh-hans': 'Chinese (Simplified)',
  'zh-hant': 'Chinese (Traditional)',
};

/** A language's name, from its store code. */
export function sourceLangName(code: string): string {
  const key = keyOf(code);
  const own = OWN_NAMES[key];
  if (own) return own;
  return langName(key);
}

/** The languages the sources are for, English first, then A to Z by name. */
export function langsOf(list: ExtensionsAnswer): string[] {
  const found = new Set<string>(['en']);
  for (const card of [...list.core, ...list.approved]) {
    if (forEvery(card.lang)) continue;
    found.add(keyOf(card.lang));
  }
  const rest = [...found].filter((l) => l !== 'en');
  rest.sort((a, b) => sourceLangName(a).localeCompare(sourceLangName(b)));
  return ['en', ...rest];
}

/** The languages picked before the reader picks any. */
const START_LANGS = ['en'];

/** What's kept, if it's a list of codes; null before a pick. */
function readKept(): string[] | null {
  const kept = readLocal<unknown>(KEY, null);
  if (!Array.isArray(kept)) return null;
  if (!kept.every((l) => typeof l === 'string')) return null;
  return kept.map(keyOf);
}

let kept: string[] | null = readKept();
const subscribers = new Set<() => void>();

const subscribe = (fn: () => void) => {
  subscribers.add(fn);
  return () => { subscribers.delete(fn); };
};
const get = () => kept;

/** The pick kept on this device, null before one. */
export function useKeptLangs(): string[] | null {
  return useSyncExternalStore(subscribe, get);
}

/** The pick kept on this device now, null before one. */
export function keptLangsNow(): string[] | null {
  return kept;
}

/** The languages picked: those kept, or before a pick English alone. */
export function pickedLangs(held: string[] | null): string[] {
  if (held) return held;
  return [...START_LANGS];
}

/** Keeps the pick on this device. */
export function keepLangs(langs: string[]) {
  kept = [...new Set(langs.map(keyOf))];
  writeLocal(KEY, kept);
  for (const fn of subscribers) fn();
}

/** The pick with one language ticked or unticked. */
export function withLang(langs: string[], lang: string): string[] {
  const key = keyOf(lang);
  if (langs.includes(key)) return langs.filter((l) => l !== key);
  return [...langs, key];
}

/** A card for one of the languages picked, or for every language. */
export function inLangs(card: ExtensionCard, langs: string[]): boolean {
  if (forEvery(card.lang)) return true;
  return langs.includes(keyOf(card.lang));
}

/** Of Breader's Default Sources, those for a language not picked: a search doesn't ask them. */
export function langsOff(list: ExtensionsAnswer, langs: string[]): string[] {
  return list.core.filter((card) => !inLangs(card, langs)).map((card) => card.pkg);
}

/** The dropdown's word: the one language, how many, or Languages when none is picked. */
export function pickedName(langs: string[]): string {
  if (langs.length === 0) return 'Languages';
  if (langs.length === 1) return sourceLangName(langs[0]);
  return `${langs.length} Languages`;
}

/** A language's name typed can be asked for: not empty, not asked already, not one listed (by name or code). */
export function canAskLang(typed: string, langs: string[], asked: string[]): boolean {
  const key = languageAskKey(typed);
  if (key === '') return false;
  for (const name of asked) {
    if (languageAskKey(name) === key) return false;
  }
  for (const lang of langs) {
    if (lang === key) return false;
    if (sourceLangName(lang).toLowerCase() === key) return false;
  }
  return true;
}

/** Tests start from nothing kept. */
export function forgetLangs() {
  kept = readKept();
}
