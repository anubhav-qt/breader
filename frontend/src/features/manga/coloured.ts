import { useEffect, useSyncExternalStore } from 'react';
import { isGone } from '@breader/shared/extensions';
import { remoteOf, type Remote } from '../../books/remote';
import { readLocal, writeLocal } from '../../lib/store';
import { keptAsPlaces, keptPlaces, sharpestColour, urlOf, type Place } from './copies';

/*
 * Coloured: a series with a colour copy (an edition, Color) shows each page from it where the reader
 * turned it on, the same page found by how it looks (reader/colour). Kept on this device: the colour
 * copies turned on, and each series' colour copy by its places' ids, as its page or the reader found it.
 */

/** A series' colour copy: its place's id, and the url it's read from (books/remote.ts). */
export interface ColourCopy {
  id: string;
  url: string;
}

const ON = 'breader.coloured.v1';
const COPIES = 'breader.colourCopies.v1';

function readOn(): Set<string> {
  const raw = readLocal<unknown>(ON, []);
  if (!Array.isArray(raw)) return new Set();
  return new Set(raw.filter((x): x is string => typeof x === 'string'));
}

function isCopy(x: unknown): x is ColourCopy {
  if (!x || typeof x !== 'object') return false;
  const c = x as Record<string, unknown>;
  return typeof c.id === 'string' && typeof c.url === 'string';
}

function readCopies(): Record<string, ColourCopy> {
  const raw = readLocal<unknown>(COPIES, {});
  const out: Record<string, ColourCopy> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, c] of Object.entries(raw)) {
    if (isCopy(c) && !isGone(c.id)) out[id] = c;
  }
  return out;
}

let on = readOn();
let copies = readCopies();
let version = 0;
const subs = new Set<() => void>();

function tell() {
  version += 1;
  for (const f of subs) f();
}

// Another tab turned one on or off, or found a colour copy.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === ON) {
      on = readOn();
      tell();
    } else if (e.key === COPIES) {
      copies = readCopies();
      tell();
    }
  });
}

const useVersion = () => useSyncExternalStore(
  (f) => {
    subs.add(f);
    return () => { subs.delete(f); };
  },
  () => version,
);

/** Turns Coloured on or off for a colour copy, on this device. */
export function setColoured(copy: ColourCopy, value: boolean) {
  const next = new Set(on);
  if (value) next.add(copy.id);
  else next.delete(copy.id);
  on = next;
  writeLocal(ON, [...on]);
  tell();
}

/** Whether Coloured is on for a colour copy; never for none. */
export function isColoured(copy: ColourCopy | null): boolean {
  if (!copy) return false;
  return on.has(copy.id);
}

/** isColoured, kept up with as it's turned on and off, here or in another tab. */
export function useColoured(copy: ColourCopy | null): boolean {
  useVersion();
  return isColoured(copy);
}

/** What a place goes by here: its id, and for a MangaDex series not in English its language, as a colour copy is in one language too. */
function placeId(w: Remote): string {
  if (w.kind === 'mangadex' && w.lang !== 'en') return `${w.key}:${w.lang}`;
  return w.key;
}

/** A series' places' ids, by the url it's read from: its own place's first, then those filling in. */
export function placeIds(url: string | undefined): string[] {
  const w = remoteOf(url);
  if (!w) return [];
  return [placeId(w), ...w.also.map(placeId)];
}

/** The colour copy noted for a series, by its places' ids; none when it's read from that copy already. */
export function colourCopyFor(ids: string[]): ColourCopy | null {
  if (ids.length === 0) return null;
  for (const id of ids) {
    const c = copies[id];
    if (!c) continue;
    if (placeIds(c.url)[0] === ids[0]) return null;
    return c;
  }
  return null;
}

/**
 * Keeps a series' colour copy by its places' ids. Never forgotten: a site away for a while mustn't take
 * the switch away, and a colour copy gone only leaves the pages grey.
 */
export function noteColourCopy(ids: string[], copy: ColourCopy) {
  const next = { ...copies };
  let changed = false;
  const own = placeIds(copy.url)[0];
  for (const id of ids) {
    if (id === own) continue;
    const had = next[id];
    if (had && had.id === copy.id && had.url === copy.url) continue;
    next[id] = copy;
    changed = true;
  }
  if (!changed) return;
  copies = next;
  writeLocal(COPIES, copies);
  tell();
}

/** The colour copy among a series' places: the sharpest of an edition, MangaDex's read in lang. */
export function colourCopyOf(places: Place[], lang: string): ColourCopy | null {
  const c = sharpestColour(places);
  if (!c) return null;
  let group: string | null = null;
  if (c.group) group = c.group.id;
  return { id: c.found.card.id, url: urlOf(c.found, group, lang) };
}

/**
 * A series' colour copy, by the url it's read from: the one noted, then any the walk kept places of
 * finds. None for a series read from its colour copy already. ask: false only reads what's noted.
 */
export function useColourCopy(url: string | undefined, ask = true): ColourCopy | null {
  useVersion();
  const ids = placeIds(url);
  const key = ids.join('|');
  useEffect(() => {
    if (!ask) return;
    const w = remoteOf(url);
    if (!w) return;
    let live = true;
    // The walk looks in English, so a site's series it has places for is read in English.
    let lang = 'en';
    let place: Parameters<typeof keptPlaces>[0] = { kind: 'source', card: { id: w.key } };
    if (w.kind === 'mangadex') {
      lang = w.lang;
      place = { kind: 'mangadex', card: { id: w.series } };
    }
    // Read already, it's in a library: an 18+ one's places are its own to ask.
    keptPlaces(place, true, lang).then(
      (saved) => {
        if (!live || !saved) return;
        const copy = colourCopyOf(keptAsPlaces(saved, lang), lang);
        if (copy) noteColourCopy(ids, copy);
      },
      () => {},
    );
    return () => { live = false; };
    // The places, by their ids.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ask]);
  return colourCopyFor(ids);
}
