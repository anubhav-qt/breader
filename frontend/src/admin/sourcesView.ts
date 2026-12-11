import type { ExtensionAdminRow, ExtensionState } from '@breader/shared/extensions';
import { ago } from './format';

/*
 * What the Sources part shows: each list, its count, the head tick, a source's facts, and the
 * trackers and languages readers asked for by name.
 */

/** The lists of readers' sources. */
export type SourceShow = 'pick' | 'approved' | 'off' | 'refused' | 'store';

/** The lists of names readers asked for: trackers (Connect Trackers) and languages (Sources' Request a Language). */
export type AskShow = 'trackers' | 'languages';

/** Every list in the Sources part: the sources', and the names readers asked for. */
export type Show = SourceShow | AskShow;

/** A list of names readers asked for. */
export function isAskShow(show: Show): show is AskShow {
  return show === 'trackers' || show === 'languages';
}

/** A name readers asked for: a tracker or a language, as the admin page lists it. */
export interface AskedName {
  /** Its name, as the first library to ask typed it. */
  name: string;
  key: string;
  libraries: number;
  first: string;
  last: string;
}

export type TickState = 'true' | 'false' | 'mixed';

/** The states each list shows; the store shows every one. */
const STATES_OF: Record<Exclude<SourceShow, 'store'>, ExtensionState[]> = {
  pick: ['new', 'queued', 'passed', 'failed'],
  approved: ['approved'],
  off: ['off'],
  refused: ['refused'],
};

/** Who wants it and where it's used, in one line. */
export function factsOf(r: ExtensionAdminRow): string {
  const facts: string[] = [];
  if (r.asks.length === 1) facts.push('Asked by 1 library');
  if (r.asks.length > 1) facts.push(`Asked by ${r.asks.length} libraries`);
  if (r.libraries === 1) facts.push('In 1 library');
  if (r.libraries > 1) facts.push(`In ${r.libraries} libraries`);
  if (r.fails > 0) facts.push(`Failed ${r.fails} checks in a row`);
  if (r.installed) facts.push('Installed');
  return facts.join(' · ');
}

export function shownRows(show: SourceShow, worth: ExtensionAdminRow[] | null, store: ExtensionAdminRow[] | null, find: string): ExtensionAdminRow[] | null {
  let rows: ExtensionAdminRow[] | null = null;
  if (show === 'store') rows = store;
  else if (worth) rows = worth.filter((r) => STATES_OF[show].includes(r.state));
  if (!rows) return null;
  const words = find.trim().toLowerCase();
  if (!words) return rows;
  return rows.filter((r) => r.name.toLowerCase().includes(words) || r.pkg.includes(words));
}

export function countOf(show: SourceShow, worth: ExtensionAdminRow[] | null, store: ExtensionAdminRow[] | null): number | null {
  if (show === 'store') {
    if (!store) return null;
    return store.length;
  }
  if (!worth) return null;
  return worth.filter((r) => STATES_OF[show].includes(r.state)).length;
}

/** The head tick for the rows shown, by their keys. */
export function tickedOf(keys: string[], ticked: ReadonlySet<string>): TickState {
  const n = keys.filter((k) => ticked.has(k)).length;
  if (n === 0) return 'false';
  if (n === keys.length) return 'true';
  return 'mixed';
}

/** The names asked for that have the words typed; null while they're still coming. */
export function shownAsks(asks: AskedName[] | null, find: string): AskedName[] | null {
  if (!asks) return null;
  const words = find.trim().toLowerCase();
  if (!words) return asks;
  return asks.filter((r) => r.key.includes(words));
}

/** How many libraries asked, and when, in one line. */
export function askFactsOf(r: AskedName): string {
  let who = `Asked by ${r.libraries} libraries`;
  if (r.libraries === 1) who = 'Asked by 1 library';
  const facts = [who, `first ${ago(r.first)}`];
  const lastAgo = ago(r.last);
  if (lastAgo !== ago(r.first)) facts.push(`last ${lastAgo}`);
  return facts.join(' · ');
}
