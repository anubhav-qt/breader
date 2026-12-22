import type { MangaFound } from '@breader/shared/manga';
import type { Category } from '../books/category';
import type { Tab } from '../components/Header';
import { idIn } from './idIn';

/*
 * The app's places, each with an address of its own, so Back, Forward, a reload and a link find it:
 *
 *   (none)            Personal
 *   #/shared          the shared libraries
 *   #/public          the public feed
 *   #/public/<tag>    a library in it, by the short id anyone can see, never its key or a token
 *   #/browse          Browse
 *   #/read/<id>       a book open
 *   #/manga/<id>      a series' page, by the id of the place it was picked in
 */

/** The library, at one of its tabs; `tag`: a public library open in Public. */
export interface LibraryPlace { name: 'library'; tab: Tab; tag?: string }
export type Route = LibraryPlace | { name: 'read'; id: string } | { name: 'series'; id: string };

export const PERSONAL: LibraryPlace = { name: 'library', tab: 'mine' };
export const PUBLIC: LibraryPlace = { name: 'library', tab: 'public' };

/** The place an address names; Personal for one that names none. */
export function parseHash(hash: string): Route {
  const read = idIn(hash, /^#\/read\/(.+)$/);
  if (read) return { name: 'read', id: read };
  const series = idIn(hash, /^#\/manga\/(.+)$/);
  if (series) return { name: 'series', id: series };
  const tag = idIn(hash, /^#\/public\/(.+)$/);
  if (tag) return { ...PUBLIC, tag };
  if (/^#\/public\/?$/.test(hash)) return PUBLIC;
  if (/^#\/shared\/?$/.test(hash)) return { name: 'library', tab: 'shelf' };
  if (/^#\/browse\/?$/.test(hash)) return { name: 'library', tab: 'browse' };
  return PERSONAL;
}

export function hashOf(route: Route): string {
  if (route.name === 'read') return `#/read/${encodeURIComponent(route.id)}`;
  if (route.name === 'series') return `#/manga/${encodeURIComponent(route.id)}`;
  if (route.tag) return `#/public/${encodeURIComponent(route.tag)}`;
  if (route.tab === 'public') return '#/public';
  if (route.tab === 'shelf') return '#/shared';
  if (route.tab === 'browse') return '#/browse';
  return '';
}

export function sameRoute(a: Route, b: Route): boolean {
  return a.name === b.name && hashOf(a) === hashOf(b);
}

/** A series' page: everywhere the series was found, the first the one picked, and what its Back says. */
/** al: its AniList id, when picked from AniList. fromSeries: opened from another series' page, which Back goes back to. */
/** kept: opened from a library's card, so its 18+ series open whatever Browse's 18+ is. */
export type SeriesAt = { found: MangaFound[]; from: string; al?: number; fromSeries?: boolean; kept?: boolean };

export const seriesId = (s: SeriesAt) => s.found[0].card.id;

/**
 * What the app keeps with a place in the browser's history, so Back and Forward, and a reload, find
 * it as it was. inApp: it was gone to from another of the app's places, so the app's own Back steps
 * back there. series: the series' page it is, or that a chapter open was read from. library: where
 * the library under a book or a series' page was. category: the shelf the library was on.
 */
export interface Kept { inApp?: boolean; series?: SeriesAt; library?: LibraryPlace; category?: Category }

export function keptNow(): Kept {
  const s: unknown = window.history.state;
  if (!s || typeof s !== 'object') return {};
  return s as Kept;
}

/** The place the browser is at. */
export const routeNow = (): Route => parseHash(window.location.hash);

/** The series' page the place in the history has, where it has one. */
export function seriesNow(route: Route): SeriesAt | null {
  if (route.name === 'library') return null;
  return keptNow().series ?? null;
}

/** The library's place: this one, or the one under a book or a series' page, where the history has it. */
export function libraryNow(route: Route): LibraryPlace | null {
  if (route.name === 'library') return route;
  return keptNow().library ?? null;
}

/** A place's whole address: with none of its own, the page's. */
const addressOf = (route: Route) => hashOf(route) || window.location.pathname + window.location.search;

/** A step on in the browser's history, from the place it's at, so Back comes back there. */
export function stepTo(next: Route, series: SeriesAt | null) {
  const kept: Kept = { inApp: true };
  if (series) kept.series = series;
  const library = libraryNow(routeNow());
  if (next.name !== 'library' && library) kept.library = library;
  window.history.pushState(kept, '', addressOf(next));
}

/** Another place in this one's stead, with no step. */
export function swapFor(next: Route, series: SeriesAt | null) {
  const { inApp, library } = keptNow();
  const kept: Kept = {};
  if (inApp) kept.inApp = true;
  if (series) kept.series = series;
  if (next.name !== 'library' && library) kept.library = library;
  window.history.replaceState(kept, '', addressOf(next));
}

/** Keeps something more with the place the browser is at. */
export function keepHere(more: Kept) {
  window.history.replaceState({ ...keptNow(), ...more }, '');
}
