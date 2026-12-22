import { useSyncExternalStore } from 'react';
import type { ExtensionCard, ExtensionsAnswer, ExtensionStore } from '@breader/shared/extensions';
import { languageAskKey } from '@breader/shared/extensions';
import { api, ApiError, OfflineError } from '../../lib/api';
import { keptLangsNow, pickedLangs } from '../../lib/mangaLangs';
import { inLangs, langsOff } from './sourceLangs';

/*
 * The reader's manga sources (docs/extensions-plan.md): Breader's Default Sources and those this
 * library turned off, the approved ones, those this library added, and those it asked for. Browse's
 * search and a series' other copies send the added ones for the languages picked (ext=) and the
 * defaults not asked (off=): those turned off and those for a language not picked (sourceLangs.ts). The server asks them for
 * this library alone (server extensions/sources.ts). A source marked 18+ is never hidden whole: only
 * its series marked 18+ hide while 18+ is off.
 */

export type SourcesState =
  | { state: 'loading' }
  | { state: 'ready'; list: ExtensionsAnswer }
  | { state: 'failed'; why: unknown };

let current: SourcesState = { state: 'loading' };
const subscribers = new Set<() => void>();
let reading: Promise<void> | null = null;

function setCurrent(next: SourcesState) {
  current = next;
  for (const fn of subscribers) fn();
}

const subscribe = (fn: () => void) => {
  subscribers.add(fn);
  return () => { subscribers.delete(fn); };
};
const get = () => current;

/** What went wrong, for the reader. Offline's own words promise a sync later, which isn't so here. */
export function messageOf(e: unknown): string {
  if (e instanceof OfflineError) return 'Breader can’t be reached right now. Try again.';
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return 'Breader couldn’t reach it.';
}

/** A server from before Breader's Default Sources or Request a Language answers without them: none, then. */
function withDefaults(list: ExtensionsAnswer): ExtensionsAnswer {
  return { ...list, core: list.core ?? [], off: list.off ?? [], askedLangs: list.askedLangs ?? [] };
}

/** Reads the library's list. One that fails keeps the list read before, if there is one. */
export function readSources(): Promise<void> {
  if (reading) return reading;
  reading = api
    .get<ExtensionsAnswer>('/v1/extensions')
    .then(
      (list) => setCurrent({ state: 'ready', list: withDefaults(list) }),
      (e) => {
        if (current.state !== 'ready') setCurrent({ state: 'failed', why: e });
      },
    )
    .finally(() => {
      reading = null;
    });
  return reading;
}

/** The list as it stands. */
export function sourcesNow(): SourcesState {
  return current;
}

export function useSources(): SourcesState {
  return useSyncExternalStore(subscribe, get);
}

/** The ones this library added that a search may ask: still approved. In one order, so the same choice is the same search. */
export function ownExt(list: ExtensionsAnswer): string[] {
  const mine = new Set(list.mine);
  const out: string[] = [];
  for (const card of list.approved) {
    if (!mine.has(card.pkg)) continue;
    out.push(card.pkg);
  }
  return out.sort();
}

/** Those of ownExt for the languages picked, or for every language. */
export function ownExtIn(list: ExtensionsAnswer, langs: string[]): string[] {
  const asked = new Set<string>();
  for (const card of list.approved) {
    if (inLangs(card, langs)) asked.add(card.pkg);
  }
  return ownExt(list).filter((pkg) => asked.has(pkg));
}

/** Of Breader's Default Sources, those this library turned off, in one order. */
export function offOf(list: ExtensionsAnswer): string[] {
  const core = new Set(list.core.map((card) => card.pkg));
  return list.off.filter((pkg) => core.has(pkg)).sort();
}

/** What a search sends besides the defaults: the library's own (ext) and the defaults not asked (off). */
export interface Picks {
  ext?: string[];
  off?: string[];
}

/**
 * The picks a search sends, leaving out what's empty. langs: the languages picked; the library's own
 * for the others aren't sent, and the defaults for them are sent as off.
 */
export function picksOf(list: ExtensionsAnswer, langs: string[]): Picks {
  const picks: Picks = {};
  const ext = ownExtIn(list, langs);
  if (ext.length > 0) picks.ext = ext;
  const off = new Set([...offOf(list), ...langsOff(list, langs)]);
  if (off.size > 0) picks.off = [...off].sort();
  return picks;
}

/**
 * What a search sends now: none until the list is read. lang: the one language a series' page is in
 * (pageLang.ts), whatever's picked; without it, the languages picked on this device.
 */
export function picksNow(lang?: string): Picks {
  if (current.state !== 'ready') return {};
  let langs = pickedLangs(keptLangsNow());
  if (lang) langs = [lang];
  return picksOf(current.list, langs);
}

/**
 * What a search sends, the list read first if it hasn't been yet: a series' page may open before
 * Browse ever did. A read that fails sends none.
 */
export async function picksFor(lang?: string): Promise<Picks> {
  if (current.state === 'loading') await readSources();
  return picksNow(lang);
}

/** One of Breader's Default Sources. */
export function isDefault(list: ExtensionsAnswer, pkg: string): boolean {
  return list.core.some((card) => card.pkg === pkg);
}

/** Ticked: a default not turned off, or one of the library's own. */
export function isOn(list: ExtensionsAnswer, pkg: string): boolean {
  if (isDefault(list, pkg)) return !list.off.includes(pkg);
  return list.mine.includes(pkg);
}

/**
 * The ticked ones that count for keeping one on: those a search asks for the languages picked (the
 * defaults on, then its own approved ones), 18+ ones too. One greyed for a language not picked is
 * never asked, so it never counts. The server can't know the languages, so it counts every one
 * (routes/extensions.ts).
 */
export function countedOn(list: ExtensionsAnswer, langs: string[]): string[] {
  const all = [...list.core, ...list.approved];
  const counted: string[] = [];
  for (const card of all) {
    if (!isOn(list, card.pkg)) continue;
    if (!inLangs(card, langs)) continue;
    counted.push(card.pkg);
  }
  return counted;
}

/**
 * How the Sources window shows one for the languages picked. live: a search asks it (its language
 * picked, or every language). grey: listed with its tick dimmed and never asked, the reader may still
 * tick or untick it: one of the library's own, or one it had as the window opened (had), so an untick
 * doesn't hide it, or an English default. Any other is hidden.
 */
export type RowLook = 'live' | 'grey' | 'hidden';

export function lookOf(list: ExtensionsAnswer, card: ExtensionCard, langs: string[], had: ReadonlySet<string>): RowLook {
  if (inLangs(card, langs)) return 'live';
  if (list.mine.includes(card.pkg)) return 'grey';
  if (had.has(card.pkg)) return 'grey';
  if (isDefault(list, card.pkg) && card.lang.toLowerCase() === 'en') return 'grey';
  return 'hidden';
}

/** Those to show, live and grey apart, each in the order they came. */
export function shownOf(list: ExtensionsAnswer, cards: ExtensionCard[], langs: string[], had: ReadonlySet<string>): { live: ExtensionCard[]; grey: ExtensionCard[] } {
  const live: ExtensionCard[] = [];
  const grey: ExtensionCard[] = [];
  for (const card of cards) {
    const look = lookOf(list, card, langs, had);
    if (look === 'live') live.push(card);
    if (look === 'grey') grey.push(card);
  }
  return { live, grey };
}

/** Unticking this one would leave none of those shown ticked: at least one source stays on. */
export function isLastOn(list: ExtensionsAnswer, pkg: string, langs: string[]): boolean {
  // An older server sends no defaults, and its search asks its own all the same.
  if (list.core.length === 0) return false;
  const on = countedOn(list, langs);
  if (on.length !== 1) return false;
  return on[0] === pkg;
}

/** A to Z by name, whatever the case ("DB" after "Dark"), then by language. */
export function byName(cards: ExtensionCard[]): ExtensionCard[] {
  return [...cards].sort((a, b) => {
    const named = a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
    if (named !== 0) return named;
    return a.lang.localeCompare(b.lang);
  });
}

/** Those first, A to Z, then the rest, A to Z. */
export function firstThenByName(cards: ExtensionCard[], first: ReadonlySet<string>): ExtensionCard[] {
  const picked: ExtensionCard[] = [];
  const rest: ExtensionCard[] = [];
  for (const card of cards) {
    if (first.has(card.pkg)) picked.push(card);
    else rest.push(card);
  }
  return [...byName(picked), ...byName(rest)];
}

/**
 * The ones the Sources window puts first while it's open: those it had, or else the library's own
 * ticked as the list stands once it's read (none before). Fixed once, so no row moves until it opens again.
 */
export function orderOnce(had: ReadonlySet<string> | null): ReadonlySet<string> | null {
  if (had) return had;
  if (current.state !== 'ready') return null;
  return new Set(current.list.mine);
}

/** The list with one added or dropped: a default turned on or off, or one of its own. */
export function withPick(list: ExtensionsAnswer, pkg: string, on: boolean): ExtensionsAnswer {
  if (isDefault(list, pkg)) {
    const off = list.off.filter((p) => p !== pkg);
    if (!on) off.push(pkg);
    return { ...list, off };
  }
  const mine = list.mine.filter((p) => p !== pkg);
  if (on) mine.push(pkg);
  return { ...list, mine };
}

/** Changes the list here, if it's read. */
function change(fn: (list: ExtensionsAnswer) => ExtensionsAnswer) {
  if (current.state !== 'ready') return;
  setCurrent({ state: 'ready', list: fn(current.list) });
}

/** Ticks one or unticks it: at once, and back as it was if the server says no. */
export async function pickSource(pkg: string, on: boolean): Promise<void> {
  change((list) => withPick(list, pkg, on));
  try {
    if (on) await api.post('/v1/extensions/add', { pkg });
    else await api.post('/v1/extensions/remove', { pkg });
  } catch (e) {
    change((list) => withPick(list, pkg, !on));
    throw e;
  }
}

/** Asks the owner for a language by name; it shows as asked. */
export async function askLanguage(name: string): Promise<void> {
  const shown = name.trim().replace(/\s+/g, ' ');
  await api.post('/v1/extensions/ask-language', { name: shown });
  const key = languageAskKey(shown);
  change((list) => ({ ...list, askedLangs: [...list.askedLangs.filter((n) => languageAskKey(n) !== key), shown] }));
}

/** Asks the owner for one; it shows as asked. */
export async function askSource(card: ExtensionCard): Promise<void> {
  await api.post('/v1/extensions/ask', { pkg: card.pkg });
  change((list) => ({ ...list, asked: [...list.asked.filter((a) => a.pkg !== card.pkg), card] }));
}

let store: Promise<ExtensionCard[]> | null = null;

/** Every other extension in the store, to ask for: read once, again after a failure. */
export function readStore(): Promise<ExtensionCard[]> {
  if (store) return store;
  const reading = api.get<ExtensionStore>('/v1/extensions/store', 20_000).then((r) => r.items);
  store = reading;
  reading.catch(() => {
    if (store === reading) store = null;
  });
  return reading;
}

/** How many names to offer under the field. */
const OFFERED = 4;

/** Of several with the one name: English first, then every language, then the first. */
function preferred(cards: ExtensionCard[]): ExtensionCard | null {
  const english = cards.find((c) => c.lang === 'en');
  if (english) return english;
  const every = cards.find((c) => c.lang === 'all');
  if (every) return every;
  return cards[0] ?? null;
}

export interface Askable {
  /** The one a Request asks for: the name typed is its whole name. */
  match: ExtensionCard | null;
  /** Names with the typed letters in them, to pick from. */
  offered: ExtensionCard[];
}

/**
 * What the typed name can ask for: a store extension of that whole name, any case, not asked for
 * already. picked: the one picked from the names offered, which wins
 * while its name is what's typed. Otherwise up to OFFERED names with the letters in them,
 * those starting with them first, English and every-language ones before the rest.
 */
export function askableFor(storeItems: ExtensionCard[], typed: string, asked: ExtensionCard[], picked: ExtensionCard | null): Askable {
  const t = typed.trim().toLowerCase();
  if (t === '') return { match: null, offered: [] };
  const askedPkgs = new Set(asked.map((a) => a.pkg));
  const open = storeItems.filter((c) => !askedPkgs.has(c.pkg));
  if (picked && picked.name.toLowerCase() === t && open.some((c) => c.pkg === picked.pkg)) {
    return { match: picked, offered: [] };
  }
  const match = preferred(open.filter((c) => c.name.toLowerCase() === t));
  if (match) return { match, offered: [] };
  const starting: ExtensionCard[] = [];
  const inside: ExtensionCard[] = [];
  for (const c of open) {
    const name = c.name.toLowerCase();
    if (name.startsWith(t)) starting.push(c);
    else if (name.includes(t)) inside.push(c);
  }
  return { match: null, offered: [...readable(starting), ...readable(inside)].slice(0, OFFERED) };
}

/** English and every-language ones first, the rest after, each in the order they came. */
function readable(cards: ExtensionCard[]): ExtensionCard[] {
  const first: ExtensionCard[] = [];
  const rest: ExtensionCard[] = [];
  for (const c of cards) {
    if (c.lang === 'en' || c.lang === 'all') first.push(c);
    else rest.push(c);
  }
  return [...first, ...rest];
}

/** Tests start from nothing read. */
export function forgetSources() {
  current = { state: 'loading' };
  store = null;
  reading = null;
}
