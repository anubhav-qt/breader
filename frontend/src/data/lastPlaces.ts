import type { NewMutation } from '@breader/shared/protocol';
import type { ReadState } from '../books/types';
import { readLocal, writeLocal } from '../lib/store';

/*
 * The last places read, as the page closes. Saving to IndexedDB takes steps a closing page may not
 * get, so the places still waiting go in localStorage, which takes none. The next start takes them
 * in, and any save that does finish drops them.
 */

type Places = Record<string, ReadState>;
const LEFT = 'breader.lastPlaces.v1';

/** This tab left them, or took them in: only then are they its to drop. */
let mine = false;

/** Keeps the places among these unsaved changes, beside any another closed tab left. */
export function keepLeft(muts: NewMutation[]) {
  const places = readLocal<Places>(LEFT, {});
  for (const m of muts) {
    if (m.type === 'read.put') places[m.bookId] = m.read;
  }
  mine = true;
  writeLocal(LEFT, places);
}

export function takeLeft(): Places {
  mine = true;
  return readLocal<Places>(LEFT, {});
}

/** The places are saved. */
export function dropLeft() {
  if (!mine) return;
  mine = false;
  try {
    localStorage.removeItem(LEFT);
  } catch { /* storage blocked */ }
}
