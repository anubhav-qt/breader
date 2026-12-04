import { useSyncExternalStore } from 'react';
import { readLocal, writeLocal } from '../../lib/store';

/*
 * An import as the shelf shows it: how far it's got, the series rising in as they're added, and
 * those found by name alone, dashed till the reader checks them. Those are kept on this device
 * till then, so a reload doesn't lose them.
 */

const UNSURE = 'breader.import.unsure.v1';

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

let view: ImportView = { running: false, total: 0, done: 0, rising: new Set(), unsure: readLocal<Unsure[]>(UNSURE, []), missing: [] };
const watchers = new Set<() => void>();

function set(next: Partial<ImportView>) {
  view = { ...view, ...next };
  if (next.unsure) writeLocal(UNSURE, next.unsure);
  watchers.forEach((w) => w());
}

export const importing = {
  start: () => set({ running: true, total: 0, done: 0, rising: new Set(), missing: [] }),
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
  end: (missing: string[]) => set({ running: false, missing }),
  /** Stopped before the end: nothing more to say. */
  stopped: () => set({ running: false }),
  /** Checked: it's the series, or it's gone. */
  checked: (id: string) => set({ unsure: view.unsure.filter((u) => u.id !== id) }),
  /** Only those still in the library stay to check. */
  keepOnly(ids: ReadonlySet<string>) {
    const unsure = view.unsure.filter((u) => ids.has(u.id));
    if (unsure.length !== view.unsure.length) set({ unsure });
  },
  get: () => view,
};

function watch(w: () => void) {
  watchers.add(w);
  return () => { watchers.delete(w); };
}

export const useImport = () => useSyncExternalStore(watch, importing.get);

/** How the card for this series shows: rising in, dashed to check, both, or as usual. */
export function useImportMark(id: string): { rising: boolean; unsure: boolean } {
  const v = useImport();
  return { rising: v.rising.has(id), unsure: v.unsure.some((u) => u.id === id) };
}
