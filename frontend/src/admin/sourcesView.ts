import type { ExtensionAdminRow, ExtensionState } from '@breader/shared/extensions';

/* What the Sources part shows: each list, its count, the head tick and a source's facts. */

export type Show = 'pick' | 'approved' | 'off' | 'refused' | 'store';

export type TickState = 'true' | 'false' | 'mixed';

/** The states each list shows; the store shows every one. */
const STATES_OF: Record<Exclude<Show, 'store'>, ExtensionState[]> = {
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

export function shownRows(show: Show, worth: ExtensionAdminRow[] | null, store: ExtensionAdminRow[] | null, find: string): ExtensionAdminRow[] | null {
  let rows: ExtensionAdminRow[] | null = null;
  if (show === 'store') rows = store;
  else if (worth) rows = worth.filter((r) => STATES_OF[show].includes(r.state));
  if (!rows) return null;
  const words = find.trim().toLowerCase();
  if (!words) return rows;
  return rows.filter((r) => r.name.toLowerCase().includes(words) || r.pkg.includes(words));
}

export function countOf(show: Show, worth: ExtensionAdminRow[] | null, store: ExtensionAdminRow[] | null): number | null {
  if (show === 'store') {
    if (!store) return null;
    return store.length;
  }
  if (!worth) return null;
  return worth.filter((r) => STATES_OF[show].includes(r.state)).length;
}

export function tickedOf(rows: ExtensionAdminRow[], ticked: ReadonlySet<string>): TickState {
  const n = rows.filter((r) => ticked.has(r.pkg)).length;
  if (n === 0) return 'false';
  if (n === rows.length) return 'true';
  return 'mixed';
}
