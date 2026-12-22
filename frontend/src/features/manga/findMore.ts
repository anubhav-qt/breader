import { FIND_STEP, sameSeries, type MangaFound } from '@breader/shared/manga';

/*
 * A search in Browse (Browse.tsx): the closest FIND_STEP the manga walk saved, then FIND_STEP the
 * sites found live, then Find more, each press adding as many again of both. A search for a saved
 * series' very name shows that one alone at first.
 */

/** How many of the sites' live series show after Find more was pressed `steps` times. */
export function liveWanted(steps: number, exact: boolean): number {
  if (exact) return FIND_STEP * steps;
  return FIND_STEP * (steps + 1);
}

/** The live series that aren't one of the saved ones shown already, in their order. */
export function notSaved<T extends { found: MangaFound[] }>(live: T[], saved: MangaFound[][]): T[] {
  return live.filter((c) => !saved.some((s) => c.found.some((f) => sameSeries(s, f))));
}

/** What to say when a search shows nothing: that a source didn't answer, rather than that there's none. lang: its name. */
export function nothingBy(q: string, lang: string | null, short: boolean): string {
  if (short) return `Some sources didn’t answer. Nothing by “${q}” so far.`;
  if (lang) return `Nothing goes by “${q}” in ${lang}.`;
  return `Nothing goes by “${q}”.`;
}

/** What's known of a search's two halves, to tell what to show at its end. */
export interface Ends {
  /** The saved page asked for hasn't come yet. */
  shelfAsking: boolean;
  /** The saved series go on past those shown. */
  shelfMore: boolean;
  /** Live series found, not counting saved ones, and how many of them are wanted. */
  live: number;
  wanted: number;
  /** The sites are still searching, or have another lot. */
  liveComing: boolean;
  /** Every saved AniList series looked up on the sites. */
  settled: boolean;
}

/** A loader while what's wanted is still coming; otherwise Find more, while there's more to find. */
export function endOf(e: Ends): 'loading' | 'more' | 'none' {
  if (e.shelfAsking || !e.settled) return 'loading';
  if (e.live < e.wanted && e.liveComing) return 'loading';
  if (e.shelfMore || e.live > e.wanted || e.liveComing) return 'more';
  return 'none';
}
