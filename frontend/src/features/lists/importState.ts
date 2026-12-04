import { useSyncExternalStore } from 'react';
import { readLocal, writeLocal } from '../../lib/store';

/*
 * An import as the shelf shows it: how far it's got, the series rising in as they're added, and
 * those found by name alone, dashed till the reader checks them. Those are kept on this device
 * till then, so a reload doesn't lose them, and every tab shows the same. One import runs at a
 * time on a device: a tab importing says so every few seconds, and the others wait for it.
 */

const UNSURE = 'breader.import.unsure.v1';
const RUNNING = 'breader.import.running.v1';
/** How often a tab importing says it still is. */
export const BEAT_MS = 5_000;
/** Not heard from for this long, a tab's import is over (it closed or crashed). */
export const STALE_MS = 15_000;

export interface ImportView {
  running: boolean;
  total: number;
  done: number;
  /** Added by this import: they rise in, their covers blank till loaded. */
  rising: ReadonlySet<string>;
  /** Found by name alone: dashed, to check. Title: the list's, to check it by. */
  unsure: readonly Unsure[];
  /** On the list, but no site has them: their titles, till the next import. */
  missing: readonly string[];
}

export interface Unsure {
  id: string;
  title: string;
}

/** The changes not on the server yet: series an import found, and checks made (data/sync.ts trackersWaiting). */
export interface Waiting {
  found: ReadonlySet<string>;
  checked: ReadonlySet<string>;
}

/** A tab importing: which, and when it last said so. */
interface Running {
  tab: string;
  at: number;
}

const tab = Math.random().toString(36).slice(2);
let beat: number | null = null;

let view: ImportView = { running: false, total: 0, done: 0, rising: new Set(), unsure: readLocal<Unsure[]>(UNSURE, []), missing: [] };
const watchers = new Set<() => void>();

function show(next: Partial<ImportView>) {
  view = { ...view, ...next };
  watchers.forEach((w) => w());
}

function set(next: Partial<ImportView>) {
  if (next.unsure) writeLocal(UNSURE, next.unsure);
  show(next);
}

/** Whether another tab on this device is importing now. */
function elsewhere(): boolean {
  const other = readLocal<Running | null>(RUNNING, null);
  if (other === null || other.tab === tab) return false;
  return Date.now() - other.at < STALE_MS;
}

function holdLock() {
  writeLocal(RUNNING, { tab, at: Date.now() } satisfies Running);
}

function letGo() {
  if (beat !== null) window.clearInterval(beat);
  beat = null;
  const held = readLocal<Running | null>(RUNNING, null);
  if (held?.tab !== tab) return;
  try { localStorage.removeItem(RUNNING); } catch { /* storage blocked */ }
}

export const importing = {
  /** Starts one, unless one is running here or in another tab: then false. */
  start(): boolean {
    if (view.running || elsewhere()) return false;
    holdLock();
    beat = window.setInterval(holdLock, BEAT_MS);
    set({ running: true, total: 0, done: 0, rising: new Set(), missing: [] });
    return true;
  },
  /** Whether one is running, here or in another tab. */
  busy: () => view.running || elsewhere(),
  total: (total: number) => set({ total }),
  done: (done: number) => set({ done }),
  /** Added; a title when it's to check, the list's. */
  added(id: string, unsureOf: string | null) {
    const rising = new Set(view.rising);
    rising.add(id);
    let unsure = view.unsure;
    if (unsureOf !== null) unsure = [...unsure.filter((u) => u.id !== id), { id, title: unsureOf }];
    set({ rising, unsure });
  },
  end(missing: string[]) {
    letGo();
    set({ running: false, missing });
  },
  /** Stopped before the end: nothing more to say. */
  stopped() {
    letGo();
    set({ running: false });
  },
  /** Checked: it's the series, or it's gone. */
  checked: (id: string) => set({ unsure: view.unsure.filter((u) => u.id !== id) }),
  /** To check again: Discard was undone. */
  unchecked(u: Unsure) {
    set({ unsure: [...view.unsure.filter((x) => x.id !== u.id), u] });
  },
  /**
   * The server's list of those waiting for a check, from an import on any device. One checked here
   * that the server hasn't heard of yet stays checked; one found here it hasn't heard of yet stays.
   */
  reconcile(server: readonly Unsure[], waiting: Waiting) {
    const unsure = server.filter((u) => !waiting.checked.has(u.id));
    for (const u of view.unsure) {
      const kept = waiting.found.has(u.id) && !waiting.checked.has(u.id);
      if (kept && !unsure.some((x) => x.id === u.id)) unsure.push(u);
    }
    set({ unsure });
  },
  /** Only those still in the library stay to check. */
  keepOnly(ids: ReadonlySet<string>) {
    const unsure = view.unsure.filter((u) => ids.has(u.id));
    if (unsure.length !== view.unsure.length) set({ unsure });
  },
  /** Another library now: its own are asked of the server. */
  clear: () => set({ unsure: [], missing: [] }),
  get: () => view,
};

// Another tab checked one or found more: shown here too, without writing it back.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== UNSURE) return;
    show({ unsure: readLocal<Unsure[]>(UNSURE, []) });
  });
  window.addEventListener('pagehide', letGo);
}

function watch(w: () => void) {
  watchers.add(w);
  return () => { watchers.delete(w); };
}

export const useImport = () => useSyncExternalStore(watch, importing.get);

/** Nothing waits for Check: no series to check and none the sites didn't have. */
export function nothingToCheck(v: ImportView): boolean {
  return v.unsure.length === 0 && v.missing.length === 0;
}

/** The same, read as a yes or no, so an import's progress doesn't draw again what asks it. */
export const useNothingToCheck = () => useSyncExternalStore(watch, () => nothingToCheck(importing.get()));

/** How the card for this series shows: rising in, dashed to check, both, or as usual. */
export function useImportMark(id: string): { rising: boolean; unsure: boolean } {
  const v = useImport();
  return { rising: v.rising.has(id), unsure: v.unsure.some((u) => u.id === id) };
}
