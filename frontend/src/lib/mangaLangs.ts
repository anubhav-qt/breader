import { useSyncExternalStore } from 'react';
import { mangaLang } from '@breader/shared/manga';
import { readLocal, writeLocal } from './store';

/*
 * The languages the reader reads manga in: one pick, ticked in Browse or in its Sources window,
 * kept on this device only. Browse's lists and search, a series' other copies and the sources asked
 * all go by it. The first one ticked is the one liked best. Before a pick: English alone.
 */

const KEY = 'breader.sourceLangs.v1';
/** Where Browse kept a language of its own until 2026-12-23, with the rest of its picks (lib/mangadex.ts). */
const BROWSE_KEY = 'breader.mangadex.v1';

/** The languages picked before the reader picks any. */
const START_LANGS = ['en'];

/** What a search may ask for: en, pt-br. The server refuses any other. */
const CODE = /^[a-z]{2,3}(-[a-z0-9]{2,4})?$/;

function tidy(langs: string[]): string[] {
  return [...new Set(langs.map(mangaLang))];
}

/** What's kept, if it's a list of codes; null before a pick. */
function readKept(): string[] | null {
  const held = readLocal<unknown>(KEY, null);
  if (!Array.isArray(held)) return null;
  if (!held.every((l) => typeof l === 'string')) return null;
  return tidy(held);
}

/** Browse's own language from before there was one pick becomes the pick, once. English or any language leaves the pick as it is. */
function moveBrowsePick() {
  const prefs = readLocal<unknown>(BROWSE_KEY, null);
  if (typeof prefs !== 'object' || prefs === null || !('lang' in prefs)) return;
  const { lang, ...rest } = prefs;
  writeLocal(BROWSE_KEY, rest);
  if (typeof lang !== 'string') return;
  if (lang === '' || lang === 'en') return;
  writeLocal(KEY, tidy([lang]));
}

/** The pick, once it's read from storage; undefined before. */
let kept: string[] | null | undefined;
const subscribers = new Set<() => void>();

const subscribe = (fn: () => void) => {
  subscribers.add(fn);
  return () => { subscribers.delete(fn); };
};

/** The pick kept on this device now, null before one. */
export function keptLangsNow(): string[] | null {
  if (kept === undefined) {
    moveBrowsePick();
    kept = readKept();
  }
  return kept;
}

/** The pick kept on this device, null before one. */
export function useKeptLangs(): string[] | null {
  return useSyncExternalStore(subscribe, keptLangsNow);
}

/** The languages picked: those kept, or before a pick English alone. */
export function pickedLangs(held: string[] | null): string[] {
  if (held) return held;
  return [...START_LANGS];
}

/** Keeps the pick on this device. */
export function keepLangs(langs: string[]) {
  kept = tidy(langs);
  writeLocal(KEY, kept);
  for (const fn of subscribers) fn();
}

/** The pick as a search sends it: a comma between, the one liked best first; empty for any language. */
export function langAsk(langs: string[]): string {
  return langs.filter((l) => CODE.test(l)).join(',');
}

/** The same, as it's kept now and as it changes. */
export function useLangAsk(): string {
  return langAsk(pickedLangs(useKeptLangs()));
}

/** Tests start from what's in storage. */
export function forgetLangs() {
  kept = undefined;
}
