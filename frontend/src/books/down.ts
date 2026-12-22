import { ApiError } from '../lib/api';
import { sources } from '../lib/mangadex';
import { isGone } from '@breader/shared/extensions';
import type { Remote } from './remote';

/*
 * Copies whose pages stopped coming, as the server keeps them (server manga/down.ts): a series is
 * read from its next best copy while its best is down (readFrom), and goes back to it by itself once
 * the server's hourly try finds it answering. A page the site didn't send puts its copy down here at
 * once, as the server does, so the reader moves on with no wait (useCopyDown), with one toast saying so.
 */

/** How long the list read last is gone by. */
const FRESH_MS = 30_000;
/** A failed page asks the list again at most this often. */
const ASK_AGAIN_MS = 5_000;

/** A copy whose page failed here is down this long on this device, as the server's next try is an hour on. */
const FAILED_FOR_MS = 60 * 60_000;

let known: { at: number; places: Set<string> } | null = null;
let asking: Promise<Set<string>> | null = null;
/** Copies whose page the site didn't send here, by when. */
const failedHere = new Map<string, number>();

/** The copies down, by their series' ids: the server's list and those failed here. fresh: asked again now, unless just asked. */
export async function downPlaces(fresh = false, now = Date.now()): Promise<Set<string>> {
  const listed = await serverDown(fresh, now);
  const places = new Set(listed);
  for (const [place, at] of failedHere) {
    if (now - at < FAILED_FOR_MS) places.add(place);
  }
  return places;
}

/** The server's list of copies down; the one read last when it can't say. */
async function serverDown(fresh: boolean, now: number): Promise<Set<string>> {
  if (known) {
    const age = now - known.at;
    if (age < ASK_AGAIN_MS) return known.places;
    if (!fresh && age < FRESH_MS) return known.places;
  }
  if (!asking) {
    asking = sources.down()
      .then((r) => new Set(r.places))
      .catch(() => known?.places ?? new Set<string>())
      .then((places) => {
        known = { at: Date.now(), places };
        return places;
      })
      .finally(() => { asking = null; });
  }
  return asking;
}

/** Forgets the list, for tests. */
export function forgetDown() {
  known = null;
  asking = null;
  movedOff.clear();
  readingNow.clear();
  failedHere.clear();
}

/** The copy a source's chapter is read in: sw:<source>:<address>:<chapter> → sw:<source>:<address>. */
export function chapterPlace(chapterId: string): string | null {
  if (!chapterId.startsWith('sw:')) return null;
  const parts = chapterId.split(':');
  if (parts.length < 4) return null;
  return parts.slice(0, 3).join(':');
}

/** Whether a copy is on a source taken away from everyone, so it never comes back. */
const isGoneCopy = (r: Remote) => r.kind === 'source' && isGone(r.id);

function isDown(r: Remote, down: Set<string>): boolean {
  if (isGoneCopy(r)) return true;
  return r.kind === 'source' && down.has(r.id);
}

/**
 * Where a series is read from, with the copies down left out: its own copy, or while that's down the
 * next best that isn't (`instead`: the one down, but never one gone for good, as there's no news in
 * that). With no other copy up, its own all the same.
 */
export function readFrom(where: Remote, down: Set<string>): { read: Remote; instead: Remote | null } {
  const up = where.also.filter((r) => !isDown(r, down));
  if (!isDown(where, down)) return { read: { ...where, also: up }, instead: null };
  const [next, ...rest] = up;
  if (!next) return { read: where, instead: null };
  const read = { ...next, also: rest };
  if (isGoneCopy(where)) return { read, instead: null };
  return { read, instead: where };
}

/** The copies a series is read from, in turn, to tell one way of reading it from another. */
export const copiesOf = (r: Remote) => [r.key, ...r.also.map((x) => x.key)].join('|');

/** Whether a page failed as its copy does when it's down or its site isn't answering. */
export function siteFailed(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e.code === 'manga_down') return true;
  if (e.code === 'manga_unreachable') return true;
  if (e.code === 'manga_source_down') return true;
  return false;
}

/** The event a reader hears when the series it's showing should be read from another copy now. */
export const COPY_DOWN = 'breader:copy-down';

/** The event the app hears to load the open series again from its next best copy, in place: `{ pos }`. */
export const SWAP_COPY = 'breader:swap-copy';

/** The copy whose page failed and moved each series on, by the series' key, till it opens again. */
const movedOff = new Map<string, string>();

/** The copies each series is read from as it's open now, by its key: a page of any other is let go of. */
const readingNow = new Map<string, string>();

/** A series opened, read from these copies: only their pages failing can move it on. */
export function readingFrom(where: Remote, reading: Remote) {
  readingNow.set(where.key, copiesOf(reading));
}

/**
 * A page failed: when its copy is down and the series would be read otherwise now, the reader is
 * told (COPY_DOWN, with the series' key) to open it again where it is.
 */
export async function pageFailed(e: unknown, chapterId: string, where: Remote, reading: Remote) {
  if (!siteFailed(e)) return;
  // A page of a copy the series has moved off already (still on its way when it moved): nothing to do.
  if (readingNow.get(where.key) !== copiesOf(reading)) return;
  // Its copy is down from now on, here at once and on the server too (it marked it as it failed).
  const place = chapterPlace(chapterId);
  if (place) failedHere.set(place, Date.now());
  const down = await downPlaces(!place);
  if (readingNow.get(where.key) !== copiesOf(reading)) return;
  const { read } = readFrom(where, down);
  if (copiesOf(read) === copiesOf(reading)) return;
  // Moving on now: the next failures of these copies, as it moves, move it no further.
  readingNow.delete(where.key);
  if (place) movedOff.set(where.key, place);
  window.dispatchEvent(new CustomEvent(COPY_DOWN, { detail: { key: where.key } }));
}

/** The copy a page failed in that moved the series on, once, as it opens again (null: none). */
export function takeMovedOff(series: string): string | null {
  const place = movedOff.get(series) ?? null;
  movedOff.delete(series);
  return place;
}

const told = new Set<string>();

/** Whether a series' switch to another copy is still to be told: once a visit for each copy down. */
export function toTell(series: string, instead: string): boolean {
  const key = `${series}|${instead}`;
  if (told.has(key)) return false;
  told.add(key);
  return true;
}
