import { useEffect, useState } from 'react';
import { createStore, del, get, keys, set } from 'idb-keyval';
import { flush } from '../data/sync';
import { ApiError } from '../lib/api';
import { mangadex, readMangaPrefs, sources } from '../lib/mangadex';
import { filesOf, typeOf, type Page } from './manga';
import type { RemoteChapter } from './types';

/*
 * Manga chapters kept to read offline (books/remote.ts): each chapter a CBZ in this browser, in a
 * database of their own, as they're many and big, with a note per series of the chapters kept. Its
 * pages are kept one by one while it comes, then packed into the CBZ and read from that in place.
 * Chapters kept before that, a page each, still read as they were. Bytes, not Blobs, as Safari on
 * iPhone can lose a Blob kept in IndexedDB (lib/store.ts). A series taken out of the library lets go
 * of its chapters the next time the app opens (sweepKept), so taking it out can still be undone.
 */

let db: ReturnType<typeof createStore> | null = null;
try {
  db = createStore('breader-manga', 'pages');
} catch {
  db = null;
}

interface Bytes { bytes: ArrayBuffer; type: string }
/**
 * A series' chapters kept here, by chapter id: their pages, their size, and whether they're all in.
 * Their label and number, as saving them in order needs them without the laptop (not on those kept
 * before that was noted).
 */
export type Kept = Record<string, { pages: number; bytes: number; done: boolean; label?: string; number?: number | null }>;

const pageKey = (chapter: string, n: number) => `${chapter}:${n}`;
const cbzKey = (chapter: string) => `cbz:${chapter}`;
const noteKey = (series: string) => `series:${series}`;

const CBZ = 'application/vnd.comicbook+zip';
const EXTENSIONS: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };

/** Page n of `of` in a chapter's CBZ: "007.jpg", numbered so the names sort in reading order. */
export function pageName(n: number, of: number, type: string): string {
  return `${String(n + 1).padStart(Math.max(3, String(of).length), '0')}.${EXTENSIONS[type] ?? 'jpg'}`;
}

/** A chapter's CBZ and its pages in order, or null when it isn't kept as one. */
interface Opened { blob: Blob; pages: Page[] }

/** The few CBZs read last, listed once: the next page of one is asked for straight after this one. */
const OPEN = 4;
const opened = new Map<string, Promise<Opened | null>>();

async function readCbz(chapter: string, store: NonNullable<typeof db>): Promise<Opened | null> {
  const v = await get<Bytes | Blob>(cbzKey(chapter), store);
  if (!v) return null;
  const blob = v instanceof Blob ? v : new Blob([v.bytes], { type: v.type });
  const pages = (await filesOf(blob)).filter((f) => typeOf(f.name)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { blob, pages };
}

function cbzOf(chapter: string): Promise<Opened | null> {
  if (!db) return Promise.resolve(null);
  let o = opened.get(chapter);
  if (o) opened.delete(chapter);
  else {
    const read = readCbz(chapter, db);
    // One that wouldn't read is tried again next time.
    read.catch(() => { if (opened.get(chapter) === read) opened.delete(chapter); });
    o = read;
  }
  opened.set(chapter, o);
  if (opened.size > OPEN) opened.delete(opened.keys().next().value!);
  return o;
}

/** A chapter's CBZ, if it's kept as one. */
export async function keptCbz(chapter: string): Promise<Blob | undefined> {
  try {
    return (await cbzOf(chapter))?.blob;
  } catch {
    return undefined;
  }
}

/** Page n of a chapter kept here, if it is. */
export async function keptPage(chapter: string, n: number): Promise<Blob | undefined> {
  if (!db) return undefined;
  try {
    const cbz = await cbzOf(chapter);
    if (cbz) return cbz.pages[n]?.read(typeOf(cbz.pages[n].name)!);
    const v = await get<Bytes>(pageKey(chapter, n), db);
    return v ? new Blob([v.bytes], { type: v.type }) : undefined;
  } catch {
    return undefined;
  }
}

/** A chapter on one of Breader's Suwayomi sources (sw:…), not on MangaDex. */
const onSource = (chapter: string) => chapter.startsWith('sw:');

/** A page through the laptop: from a source as it is, or from MangaDex, smaller with data saver on. */
function askPage(chapter: string, n: number): Promise<Blob> {
  if (onSource(chapter)) return sources.page(chapter, n);
  return mangadex.page(chapter, n, readMangaPrefs().saver);
}

async function fetchPage(chapter: string, n: number): Promise<Blob> {
  try {
    return await askPage(chapter, n);
  } catch (e) {
    // A library made in this browser a moment ago may not be signed in yet: its first sync does it.
    if (!(e instanceof ApiError && e.code === 'signed_out')) throw e;
    await flush();
    return askPage(chapter, n);
  }
}

/** A page to read: kept here, or through the laptop. */
export async function pageFor(chapter: string, n: number): Promise<Blob> {
  return (await keptPage(chapter, n)) ?? fetchPage(chapter, n);
}

/** A chapter's pages: as kept here, or as its source counts them. A library made a moment ago signs in with its first sync. */
export async function countPages(chapter: string): Promise<number> {
  const cbz = await cbzOf(chapter).catch(() => null);
  if (cbz) return cbz.pages.length;
  try {
    return await sources.pages(chapter);
  } catch (e) {
    if (!(e instanceof ApiError && e.code === 'signed_out')) throw e;
    await flush();
    return sources.pages(chapter);
  }
}

/** A series' chapters kept here. */
export const keptNote = (series: string) => noteOf(series);

async function noteOf(series: string): Promise<Kept> {
  if (!db) return {};
  try {
    return (await get<Kept>(noteKey(series), db)) ?? {};
  } catch {
    return {};
  }
}

/** A chapter's pages as one CBZ, kept. The pictures are packed already, so they're only stored in it. Its size. */
async function pack(chapter: string, pages: Blob[], store: NonNullable<typeof db>): Promise<number> {
  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();
  pages.forEach((p, n) => zip.file(pageName(n, pages.length, p.type), p));
  const cbz = await zip.generateAsync({ type: 'blob', compression: 'STORE', mimeType: CBZ });
  await set(cbzKey(chapter), { bytes: await cbz.arrayBuffer(), type: CBZ } satisfies Bytes, store);
  opened.delete(chapter);
  return cbz.size;
}

/** Lets go of a chapter's pages kept one by one. */
async function dropPages(chapter: string, pages: number, store: NonNullable<typeof db>) {
  for (let n = 0; n < pages; n++) await del(pageKey(chapter, n), store).catch(() => {});
}

/* ---- Keeping chapters, one page at a time, in the background ---- */

export interface Keeping {
  series: string;
  chapter: string;
  label: string;
  done: number;
  of: number;
}

let queue: Array<{ series: string; chapter: RemoteChapter }> = [];
let now: Keeping | null = null;
/** The last trouble keeping each series' chapters. */
const failedOf = new Map<string, string>();
/** The device ran out of room for more: nothing more is kept until the reader makes some. */
let full = false;
let stopped = false;
/** Each series' chapters that wouldn't come, one after another: past GIVE_UP, its rest wait for another try too. */
const missedOf = new Map<string, number>();
/** A chapter that won't come is passed over; this many in a row, and the site or the laptop is likely down. */
const GIVE_UP = 3;
/** Series let go of while one of their chapters was being kept: what it brought goes too. */
const gone = new Set<string>();
/** Chapters let go of while being kept: what they brought goes too. */
const goneChapters = new Set<string>();
/** The chapter under way, stopped on its own: the rest of the queue carries on. */
let dropped: string | null = null;
/** Chapters that wouldn't come, or were left when keeping gave up, and their series: each tried again when asked. */
const missedIds = new Map<string, string>();
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

async function run() {
  if (now || !db) return;
  const store = db;
  while (queue.length && !stopped) {
    const { series, chapter } = queue.shift()!;
    // Under way from the moment it leaves the queue, so it's never shown as neither.
    now = { series, chapter: chapter.id, label: chapter.label, done: 0, of: chapter.pages };
    tell();
    let bytes = 0;
    try {
      const note = await noteOf(series);
      if (note[chapter.id]?.done) continue;
      // A source's chapter not opened yet: counted first.
      let pages = chapter.pages;
      if (!pages && onSource(chapter.id)) pages = await countPages(chapter.id);
      if (!pages) throw new Error(`${chapter.label} has no pages to keep.`);
      now = { ...now, of: pages };
      const label = { label: chapter.label, number: chapter.number };
      await editNote(series, (n) => {
        n[chapter.id] = { pages, bytes: n[chapter.id]?.bytes ?? 0, done: false, ...label };
      });
      tell();
      const got: Blob[] = [];
      const cut = () => stopped || dropped === chapter.id;
      for (let n = 0; n < pages; n++) {
        if (cut()) break;
        let blob = await keptPage(chapter.id, n);
        if (!blob) {
          // Once more, then it waits for another try.
          const get = () => fetchPage(chapter.id, n);
          blob = await get().catch(get);
          await set(pageKey(chapter.id, n), { bytes: await blob.arrayBuffer(), type: blob.type } satisfies Bytes, store);
        }
        bytes += blob.size;
        got.push(blob);
        now = { ...now, done: n + 1 };
        tell();
      }
      const letGoOf = () => gone.has(series) || goneChapters.has(chapter.id);
      if (letGoOf()) {
        await dropPages(chapter.id, pages, store);
        await editNote(series, (n) => {
          delete n[chapter.id];
        });
        continue;
      }
      // All in: packed into the CBZ, and the pages kept one by one, for stopping and starting again, let go.
      const whole = !cut();
      if (whole) {
        bytes = await pack(chapter.id, got, store);
        await dropPages(chapter.id, pages, store);
      }
      // Let go of while it was packed: what it packed goes too, never noted as kept.
      let goneWhilePacked = false;
      await editNote(series, (n) => {
        if (letGoOf()) {
          goneWhilePacked = true;
          delete n[chapter.id];
          return;
        }
        n[chapter.id] = { pages, bytes, done: whole, ...label };
      });
      if (goneWhilePacked) {
        await del(cbzKey(chapter.id), store).catch(() => {});
        opened.delete(chapter.id);
        continue;
      }
      missedOf.delete(series);
    } catch (e) {
      missedIds.set(chapter.id, series);
      if (outOfRoom(e)) {
        // No room for any series.
        full = true;
        giveUp(() => true);
        continue;
      }
      let trouble = 'A page wouldn’t come.';
      if (e instanceof Error) trouble = e.message;
      failedOf.set(series, trouble);
      const inARow = (missedOf.get(series) ?? 0) + 1;
      missedOf.set(series, inARow);
      // Only this series' source is likely down: the others carry on.
      if (inARow >= GIVE_UP) giveUp((q) => q.series === series);
    } finally {
      dropped = null;
      goneChapters.delete(chapter.id);
      // Done with, however it ended, so the series' next chapter is never taken for let go of.
      gone.delete(series);
    }
  }
  now = null;
  stopped = false;
  missedOf.clear();
  tell();
  // Chapters asked for while keeping was stopping: their turn now.
  if (queue.length) void run();
}

/** Keeping these stops for now: those waiting are marked as not come, to try again. */
function giveUp(these: (q: (typeof queue)[number]) => boolean) {
  for (const q of queue) {
    if (these(q)) missedIds.set(q.chapter.id, q.series);
  }
  queue = queue.filter((q) => !these(q));
}

/** The browser's room for what it keeps is used up, or the device's memory for packing a chapter. */
export function outOfRoom(e: unknown): boolean {
  if (e instanceof RangeError) return true;
  return e instanceof DOMException && e.name === 'QuotaExceededError';
}

/** What the reader's told when the device is out of room: to save what's here to it, then let it go. */
export const FULL = 'This device is out of room. Save what’s downloaded as a CBZ or PDF, then remove it here to make room.';

/**
 * Keeps these chapters of a series here, after any already being kept. A source's chapter not
 * opened yet (no pages) is counted when its turn comes.
 */
export function keepChapters(series: string, chapters: RemoteChapter[]) {
  failedOf.delete(series);
  full = false;
  const queued = new Set(queue.map((q) => q.chapter.id));
  for (const c of chapters) {
    if (!(c.pages > 0 || onSource(c.id)) || queued.has(c.id) || stillComing(c.id)) continue;
    missedIds.delete(c.id);
    queue.push({ series, chapter: c });
    queued.add(c.id);
  }
  tell();
  void run();
}

/**
 * The chapter under way and not being stopped. One being stopped or let go of (Undo right after a
 * remove) is asked for again after it.
 */
function stillComing(chapter: string): boolean {
  if (now?.chapter !== chapter) return false;
  if (stopped || dropped === chapter) return false;
  if (goneChapters.has(chapter) || gone.has(now.series)) return false;
  return true;
}

/** Stops keeping: the chapter under way is left part kept, to finish another time. */
export function stopKeeping() {
  queue = [];
  if (now) stopped = true;
  tell();
}

/** Stops keeping one chapter, waiting or under way, and the rest carry on. Part kept, it finishes another time. */
export function stopChapter(chapter: string) {
  queue = queue.filter((q) => q.chapter.id !== chapter);
  if (now?.chapter === chapter) dropped = chapter;
  tell();
}

/** Lets go of a series' kept chapters: all of them, or those named. */
export async function letGo(series: string, chapters?: string[]) {
  if (!db) return;
  const store = db;
  if (chapters) {
    // Only these: the rest keep coming.
    for (const id of chapters) {
      if (now?.chapter === id) goneChapters.add(id);
      stopChapter(id);
      missedIds.delete(id);
    }
  } else {
    // The chapter under way stops if it's this series'; other series' keep coming.
    if (now?.series === series) {
      gone.add(series);
      dropped = now.chapter;
    }
    queue = queue.filter((q) => q.series !== series);
    for (const [id, of] of missedIds) {
      if (of === series) missedIds.delete(id);
    }
  }
  // Marked as not kept first, so they never open while their files go, and are still noted (to let
  // go of again) if the page closes before they're gone.
  const going: Array<{ id: string; pages: number }> = [];
  await editNote(series, (note) => {
    for (const [id, c] of Object.entries(note)) {
      if (chapters && !chapters.includes(id)) continue;
      going.push({ id, pages: c.pages });
      c.done = false;
    }
  });
  for (const c of going) opened.delete(c.id);
  tell();
  for (const c of going) {
    await dropPages(c.id, c.pages, store);
    await del(cbzKey(c.id), store).catch(() => {});
  }
  await editNote(series, (note) => {
    for (const c of going) {
      // One kept again meanwhile stays.
      if (!note[c.id]?.done) delete note[c.id];
    }
  });
  tell();
}

/** A series' note of what it keeps, or none once it keeps nothing. */
async function writeNote(series: string, note: Kept, store: NonNullable<typeof db>) {
  if (Object.keys(note).length) await set(noteKey(series), note, store);
  else await del(noteKey(series), store).catch(() => {});
}

/** The note changes asked for so far, made one after another. */
let noteEdits: Promise<void> = Promise.resolve();

/**
 * Changes a series' note: read, changed and written before the next change reads it, so keeping
 * and letting go at once never write over each other.
 */
function editNote(series: string, change: (note: Kept) => void): Promise<void> {
  const store = db;
  if (!store) return Promise.resolve();
  const edit = noteEdits.then(async () => {
    const note = await noteOf(series);
    change(note);
    await writeNote(series, note, store);
  });
  noteEdits = edit.catch(() => {});
  return edit;
}

/** Series no longer in the library let go of what they kept. */
export async function sweepKept(live: ReadonlySet<string>) {
  if (!db) return;
  try {
    const all = (await keys(db)).map(String).filter((k) => k.startsWith('series:'));
    for (const k of all) {
      const series = k.slice('series:'.length);
      if (!live.has(series)) await letGo(series);
    }
  } catch {
    // Nothing kept, or nothing to read it with.
  }
}

/**
 * How keeping a series goes: the chapter under way, those waiting (their ids), those that wouldn't
 * come (any series' ids), the last trouble, and whether the device is out of room.
 */
export interface KeptState {
  now: Keeping | null;
  queued: number;
  waiting: string[];
  missed: string[];
  failed: string | null;
  full: boolean;
}

/** How keeping a series goes, now. */
export function keepingOf(series: string): KeptState {
  const waiting = queue.filter((q) => q.series === series).map((q) => q.chapter.id);
  let mine: Keeping | null = null;
  if (now?.series === series) mine = now;
  return { now: mine, queued: waiting.length, waiting, missed: [...missedIds.keys()], failed: failedOf.get(series) ?? null, full };
}

/** Told each time keeping moves on; returns a way to stop being told. */
export function onKeeping(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** What a series has kept here, and what's being kept now. */
export function useKept(series: string | undefined) {
  const [kept, setKept] = useState<Kept>({});
  const [state, setState] = useState<KeptState>({ now: null, queued: 0, waiting: [], missed: [], failed: null, full: false });
  useEffect(() => {
    if (!series) return;
    let live = true;
    const update = () => {
      void noteOf(series).then((k) => { if (live) setKept(k); });
      setState(keepingOf(series));
    };
    update();
    const off = onKeeping(update);
    return () => { live = false; off(); };
  }, [series]);
  return { kept, ...state };
}
