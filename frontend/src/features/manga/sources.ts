import { useSyncExternalStore } from 'react';
import type { ExtensionCard, ExtensionsAnswer, ExtensionStore } from '@breader/shared/extensions';
import { api, ApiError, OfflineError } from '../../lib/api';

/*
 * The reader's own manga sources (docs/extensions-plan.md): the approved ones, those this library
 * added, and those it asked for. Browse's search and a series' other copies send the added ones
 * (ext=); the server asks them for this library alone (server extensions/sources.ts).
 */

export type SourcesState =
  | { state: 'loading' }
  | { state: 'ready'; list: ExtensionsAnswer }
  | { state: 'failed'; message: string };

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

/** Reads the library's list. One that fails keeps the list read before, if there is one. */
export function readSources(): Promise<void> {
  if (reading) return reading;
  reading = api
    .get<ExtensionsAnswer>('/v1/extensions')
    .then(
      (list) => setCurrent({ state: 'ready', list }),
      (e) => {
        if (current.state !== 'ready') setCurrent({ state: 'failed', message: messageOf(e) });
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

/**
 * The ones this library added that a search may ask: still approved, and 18+ ones only with 18+
 * on. In one order, so the same choice is the same search.
 */
export function ownExt(list: ExtensionsAnswer, adult: boolean): string[] {
  const mine = new Set(list.mine);
  const out: string[] = [];
  for (const card of list.approved) {
    if (!mine.has(card.pkg)) continue;
    if (card.adult && !adult) continue;
    out.push(card.pkg);
  }
  return out.sort();
}

/** What a search sends now: none until the list is read. */
export function extNow(adult: boolean): string[] | undefined {
  if (current.state !== 'ready') return undefined;
  const ext = ownExt(current.list, adult);
  if (ext.length === 0) return undefined;
  return ext;
}

/**
 * What a search sends, the list read first if it hasn't been yet: a series' page may open before
 * Browse ever did. A read that fails sends none.
 */
export async function extFor(adult: boolean): Promise<string[] | undefined> {
  if (current.state === 'loading') await readSources();
  return extNow(adult);
}

/** The cards to show: 18+ ones only with 18+ on. */
export function forAdult(cards: ExtensionCard[], adult: boolean): ExtensionCard[] {
  if (adult) return cards;
  return cards.filter((card) => !card.adult);
}

/** A to Z by name, whatever the case ("DB" after "Dark"), then by language. */
export function byName(cards: ExtensionCard[]): ExtensionCard[] {
  return [...cards].sort((a, b) => {
    const named = a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
    if (named !== 0) return named;
    return a.lang.localeCompare(b.lang);
  });
}

/** The list with one added or dropped. */
export function withPick(list: ExtensionsAnswer, pkg: string, on: boolean): ExtensionsAnswer {
  const mine = list.mine.filter((p) => p !== pkg);
  if (on) mine.push(pkg);
  return { ...list, mine };
}

/** Changes the list here, if it's read. */
function change(fn: (list: ExtensionsAnswer) => ExtensionsAnswer) {
  if (current.state !== 'ready') return;
  setCurrent({ state: 'ready', list: fn(current.list) });
}

/** Adds one to the library or drops it: ticked at once, and back as it was if the server says no. */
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
 * already, 18+ ones only with 18+ on. picked: the one picked from the names offered, which wins
 * while its name is what's typed. Otherwise up to OFFERED names with the letters in them,
 * those starting with them first, English and every-language ones before the rest.
 */
export function askableFor(storeItems: ExtensionCard[], typed: string, asked: ExtensionCard[], adult: boolean, picked: ExtensionCard | null): Askable {
  const t = typed.trim().toLowerCase();
  if (t === '') return { match: null, offered: [] };
  const askedPkgs = new Set(asked.map((a) => a.pkg));
  const open = forAdult(storeItems, adult).filter((c) => !askedPkgs.has(c.pkg));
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
