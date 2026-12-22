import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Edit, Mutation, NewMutation, PullResponse } from '@breader/shared/protocol';
import type { ListStatus } from '@breader/shared/manga';
import { forget } from '../books/load';
import { finishedMark, laterMark, type MarkPlace } from '../books/mark';
import { remoteOf } from '../books/remote';
import { report } from '../lib/report';
import { Cleared, clearLocal, LIFE, store } from '../lib/store';
import { onNews, tell, withData } from '../lib/tabs';
import type { BookEdit, BookRecord, ReadState } from '../books/types';
import { normColor, pickColor } from './colors';
import { sampleRecords, shownCover, withCoverKept } from './library';
import { newId, newLibraryKey } from '../lib/key';
import { countLocked } from './readTime';
import { dropLeft, keepLeft, takeLeft } from './lastPlaces';
import { queueSharedAdd, sendSharedAdds } from './sharedAdds';
import { shelfCover } from './shelf';
import { KEYS_STORE } from '../features/keys/store';
import { finishedStatus, readOnStatus } from '../features/lists/place';
import { adopt, editFromWire, enterAccount, fromWire, queueLocked, startSync, toWire, type LibraryData, type SyncHost } from './sync';

export interface ShelfItem extends BookRecord {
  /** Its card's identity in the gallery, when that isn't its id: a copy stands where its shared book stood. */
  key?: string;
  coverUrl?: string;
  /** Opened in the reader at least once. */
  opened: boolean;
  favorite: boolean;
  /** Lets an AI read along (BookEdit.ai). */
  ai: boolean;
  /** Someone else turned that on first (BookEdit.aiElsewhere). */
  aiElsewhere: boolean;
  /** A series sent to the reader's connected trackers, unless they keep it off (BookEdit.track). */
  tracked: boolean;
  /** The reader picked its colour (BookEdit.color): a hero shows that, not its cover's. */
  ownColor?: boolean;
  /** Where it is on the reader's list (BookEdit.status); none goes by how far it's read. */
  status?: ListStatus;
  /** The genres it was added with, under the reader's own picks (`genre` is what it's filed under). */
  addedGenre?: string;
  /** Set by the reader in the edit popover, which a guess never replaces. */
  own?: { series?: boolean; genre?: boolean };
  /** Filled in from its title and the books like it as it's shown (gallery/fill.ts), not saved. */
  guessed?: { series?: boolean; index?: boolean; genre?: boolean };
  /** A book in someone's shared library that the reader has in their own too. */
  kept?: boolean;
}

/** A removed book, kept in memory so it can be put back. */
export interface RemovedBook {
  rec: BookRecord;
  index: number;
  data?: Blob | string;
  cover?: Blob;
  read?: ReadState;
  edit?: BookEdit;
}

interface State extends LibraryData {
  ready: boolean;
  /** Object URLs of the covers read so far, by book id: those whose cards came near the screen (data/cover.ts). */
  covers: Record<string, string>;
  /** Copies of shared books this library can't keep any more; they hide until shared again. */
  lapsed: ReadonlySet<string>;
}

/*
 * The reader's own library. This browser is the first place it's saved; once the library has a
 * key, every change is also queued for the server (data/sync.ts), and changes made in other
 * browsers are merged in.
 *
 * Several tabs can hold the library at once. So a change isn't a new copy of the library but a
 * function of it: the tab shows it at once, then applies it to the library as stored, under the
 * data lock, and queues it for the server in the same step. Other tabs hear about it and reload.
 * No tab ever writes back a copy it loaded earlier.
 */

interface Change {
  fn: (d: LibraryData) => Partial<LibraryData>;
  muts: NewMutation[];
  uploads: string[];
  done: () => void;
}

const EMPTY: LibraryData = { records: [], reads: {}, edits: {}, key: null };

/** The library as last read from or written to IndexedDB. */
let stored: LibraryData = EMPTY;
/** This tab's changes not yet saved, in order. */
let unsaved: Change[] = [];
let covers: Record<string, string> = {};
const coverLoads = new Set<string>();
/** Books whose cards came near the screen this visit. */
const seenCards = new Set<string>();
/** Covers just read, shown together a moment later: each showing goes through the whole library. */
let justRead: Record<string, string> = {};
const TOGETHER_MS = 30;
/** Books marked as having a cover whose image this browser doesn't hold. */
const noCover = new Set<string>();
let lapsed: ReadonlySet<string> = new Set();
let view: State = { ready: false, ...EMPTY, covers, lapsed };
const subscribers = new Set<() => void>();
/** The library has been read from IndexedDB. Until then nothing says it's empty. */
let loaded = false;
let started: Promise<void> | null = null;
let notice: ((text: string) => void) | undefined;
let saveTimer = 0;
let saveAt = 0;
/** Saves that failed one after another, so the next waits longer. */
let failedSaves = 0;

const apply = (d: LibraryData, c: Change): LibraryData => ({ ...d, ...c.fn(d) });

/** Recomputes what this tab shows: the stored library with this tab's unsaved changes on top. */
function show() {
  const d = unsaved.reduce(apply, stored);
  showCovers(d.records);
  view = { ready: loaded, ...d, covers, lapsed };
  subscribers.forEach((s) => s());
}

/** Keeps an object URL for the covers of books whose cards were seen, and lets go of those of books gone. */
function showCovers(records: BookRecord[]) {
  const want = new Set(records.filter((r) => r.hasCover).map((r) => r.id));
  const gone = Object.keys(covers).filter((id) => !want.has(id));
  if (gone.length) {
    covers = { ...covers };
    for (const id of gone) {
      URL.revokeObjectURL(covers[id]);
      delete covers[id];
    }
  }
  for (const id of want) if (seenCards.has(id)) readCover(id);
}

/** Reads one book's cover from this browser, to show with the others read at that moment. */
function readCover(id: string) {
  if (covers[id] || justRead[id] || coverLoads.has(id) || noCover.has(id)) return;
  coverLoads.add(id);
  void store.get<Blob>(`cover:${id}`).catch(() => null).then((blob) => {
    coverLoads.delete(id);
    // It couldn't be read: asked for again as the library next changes.
    if (blob === null) return;
    if (!blob) { noCover.add(id); return; }
    if (!view.records.some((r) => r.id === id)) return;
    if (Object.keys(justRead).length === 0) window.setTimeout(showJustRead, TOGETHER_MS);
    justRead[id] = URL.createObjectURL(blob);
  });
}

function showJustRead() {
  covers = { ...covers, ...justRead };
  justRead = {};
  show();
}

/** A book's cover, once its card comes near the screen (data/cover.ts). */
export function wantCover(id: string) {
  if (seenCards.has(id)) return;
  seenCards.add(id);
  if (view.records.some((r) => r.id === id && r.hasCover)) readCover(id);
}

/** Books in `before` that aren't in `after`: drop what this tab keeps of them. */
function forgetGone(before: LibraryData, after: LibraryData) {
  const ids = new Set(after.records.map((r) => r.id));
  for (const r of before.records) if (!ids.has(r.id)) forget(r.id);
}

/** The library as stored. Throws when it can't be read, which is never the same as an empty one. */
async function loadStored(): Promise<LibraryData> {
  const [records, reads, edits, key] = await Promise.all([
    store.get<BookRecord[]>('records'),
    store.get<Record<string, ReadState>>('reads'),
    store.get<Record<string, BookEdit>>('edits'),
    store.get<string>('libraryKey'),
  ]);
  return { records: records ?? [], reads: reads ?? {}, edits: edits ?? {}, key: key ?? null };
}

/** Saves what changed of the library, and `also` with it: all of it or nothing. */
async function writeStored(next: LibraryData, prev: LibraryData, also: Record<string, unknown> = {}) {
  const changed = { ...also };
  if (next.records !== prev.records) changed.records = next.records;
  if (next.reads !== prev.reads) changed.reads = next.reads;
  if (next.edits !== prev.edits) changed.edits = next.edits;
  if (next.key !== prev.key) changed.libraryKey = next.key;
  if (Object.keys(changed).length) await store.save(changed);
}

/**
 * With the data lock held: applies this tab's unsaved changes to the library as stored, saves it,
 * and queues the changes for the server. Returns the library as now stored. When it can't be read
 * or saved it throws, with nothing written and the changes still here.
 */
async function settleLocked(): Promise<LibraryData> {
  const batch = unsaved.slice();
  const before = await loadStored();
  const next = batch.reduce(apply, before);
  if (batch.length) {
    try {
      await writeStored(next, before);
    } catch (err) {
      // They're only in this tab, and shown: whoever waits for them needn't wait for room.
      batch.forEach((c) => c.done());
      throw err;
    }
    await queueLocked(batch.flatMap((c) => c.muts), batch.flatMap((c) => c.uploads));
    tell('library');
  }
  forgetGone(stored, next);
  stored = next;
  loaded = true;
  unsaved = unsaved.slice(batch.length);
  if (batch.length) dropLeft();
  batch.forEach((c) => c.done());
  show();
  return next;
}

function scheduleSave(wait: number) {
  const at = Date.now() + wait;
  // A save already coming sooner takes this change along.
  if (saveTimer && saveAt <= at) return;
  window.clearTimeout(saveTimer);
  saveAt = at;
  saveTimer = window.setTimeout(() => {
    saveTimer = 0;
    withData(settleLocked).then(() => { failedSaves = 0; }, saveFailed);
  }, wait);
}

/** The changes stay shown and unsaved, and are tried again after 2 seconds, then longer each time, a minute at most. */
function saveFailed(err: unknown) {
  if (err instanceof Cleared) return;
  console.warn('Couldn’t save the library:', err);
  failedSaves += 1;
  if (failedSaves === 1) report(err, { in: 'library save' });
  // Twice in a row is no passing trouble.
  if (failedSaves === 2) notice?.('This device couldn’t save your changes: it may be full. They’re only here until this page closes.');
  scheduleSave(Math.min(60_000, 1000 * 2 ** failedSaves));
}

/**
 * Makes a change: shown at once, saved and queued for the server within `wait` ms. Resolves once
 * it's saved.
 */
function change(fn: Change['fn'], muts: NewMutation[] = [], opts: { uploads?: string[]; wait?: number } = {}): Promise<void> {
  return new Promise((done) => {
    unsaved.push({ fn, muts, uploads: opts.uploads ?? [], done });
    show();
    scheduleSave(opts.wait ?? 0);
  });
}

const without = <T>(o: Record<string, T>, id: string) => {
  const out = { ...o };
  delete out[id];
  return out;
};

export const editToWire = (patch: BookEdit): Edit => ({
  ...('title' in patch ? { title: patch.title?.trim() || null } : {}),
  ...('color' in patch ? { color: patch.color ?? null } : {}),
  ...('favorite' in patch ? { favorite: !!patch.favorite } : {}),
  ...('series' in patch ? { series: patch.series === undefined ? null : patch.series.trim() } : {}),
  ...('seriesIndex' in patch ? { seriesIndex: patch.seriesIndex ?? null } : {}),
  ...('genre' in patch ? { genre: patch.genre ?? null } : {}),
  ...('ai' in patch ? { ai: !!patch.ai } : {}),
  ...('adult' in patch ? { adult: patch.adult ?? null } : {}),
  ...('status' in patch ? { status: patch.status ?? null } : {}),
  ...('track' in patch ? { track: patch.track === false ? false : null } : {}),
});

/** Whether a book is a manga series read from a catalogue, whose mark goes by its chapters (shared marks.ts). */
const isSeries = (r: BookRecord) => r.source === 'remote';

/** What's read of a book here, with another reading of it taken in: the later place, the most words and the later mark. */
function laterRead(local: ReadState | undefined, read: ReadState, series: boolean): ReadState {
  const wordsRead = Math.max(local?.wordsRead ?? 0, read.wordsRead ?? 0);
  const mark = laterMark(local?.mark, read.mark, series);
  const kept = { wordsRead, ...(mark ? { mark } : {}) };
  if (!local || local.lastOpened < read.lastOpened) return { ...read, ...kept };
  if (wordsRead > (local.wordsRead ?? 0) || mark !== local.mark) return { ...local, ...kept };
  return local;
}

/** Merges what other browsers did. Changes the server hasn't seen yet (`pending`) win. */
export function mergePull(d: LibraryData, pull: PullResponse, pending: Mutation[]): { next: LibraryData; gone: string[] } {
  const pendingIds = (type: Mutation['type']) =>
    new Set(pending.flatMap((m) => (m.type === type && 'bookId' in m ? [m.bookId] : [])));
  const removing = pendingIds('book.remove');
  const restoring = pendingIds('book.restore');
  const adding = new Set(pending.flatMap((m) => (m.type === 'book.put' ? [m.book.id] : [])));
  const pendingEdits = new Map(pending.flatMap((m) => (m.type === 'edit.put' ? [[m.bookId, m.edit] as const] : [])));

  const records = [...d.records];
  const edits = { ...d.edits };
  const reads = { ...d.reads };
  const gone: string[] = [];
  const drop = (i: number) => {
    const [r] = records.splice(i, 1);
    gone.push(r.id);
    delete edits[r.id];
    delete reads[r.id];
  };

  for (const b of pull.books) {
    const i = records.findIndex((r) => r.id === b.id);
    if (b.removedAt !== null && !restoring.has(b.id)) {
      if (i >= 0) drop(i);
      continue;
    }
    if (removing.has(b.id)) continue; // removed here; the server hears about it on the next push
    const rec = fromWire(b, i >= 0 ? records[i] : undefined);
    if (i >= 0) records[i] = rec;
    else records.unshift(rec);

    const edit: BookEdit = { ...editFromWire(b.edit) };
    const mine = pendingEdits.get(b.id);
    if (mine?.title !== undefined) edit.title = mine.title ?? undefined;
    if (mine?.color !== undefined) edit.color = mine.color ?? undefined;
    if (mine?.favorite !== undefined) edit.favorite = mine.favorite;
    if (mine?.series !== undefined) edit.series = mine.series ?? undefined;
    if (mine?.seriesIndex !== undefined) edit.seriesIndex = mine.seriesIndex ?? undefined;
    if (mine?.genre !== undefined) edit.genre = mine.genre ?? undefined;
    if (mine?.ai !== undefined) edit.ai = mine.ai;
    if (mine?.adult !== undefined) edit.adult = mine.adult ?? undefined;
    if (mine?.status !== undefined) edit.status = mine.status ?? undefined;
    if (mine?.track !== undefined) edit.track = mine.track ?? undefined;
    for (const k of Object.keys(edit) as Array<keyof BookEdit>) {
      if (edit[k] === undefined) delete edit[k];
      // A switch off is no edit; but an 18+ mark of false says it isn't 18+, and a series kept off the trackers is one.
      else if (edit[k] === false && k !== 'adult' && k !== 'track') delete edit[k];
    }
    if (Object.keys(edit).length) edits[b.id] = edit;
    else delete edits[b.id];
  }
  // The whole library: a synced book it doesn't list was removed while this browser was away.
  if (pull.full) {
    const listed = new Set(pull.books.map((b) => b.id));
    for (let i = records.length - 1; i >= 0; i--) {
      const r = records[i];
      if (r.source !== 'placeholder' && !listed.has(r.id) && !adding.has(r.id)) drop(i);
    }
  }
  // The most recent reading session wins. This browser's unsent place is always newer. Words read
  // and the mark only go forward, whichever it is.
  const series = new Set(records.filter(isSeries).map((r) => r.id));
  for (const { bookId, read } of pull.reads) reads[bookId] = laterRead(reads[bookId], read, series.has(bookId));
  return { next: { ...d, records, edits, reads }, gone };
}

const host: SyncHost = {
  snapshot: () => view,
  settleLocked,
  async applyLocked(pull, pending) {
    const { next, gone } = mergePull(stored, pull, pending);
    await writeStored(next, stored);
    for (const id of gone) {
      forget(id);
      await store.del(`file:${id}`);
      await store.del(`cover:${id}`);
    }
    stored = next;
    tell('library');
    show();
    // After the pull is saved, as a change of its own.
    window.setTimeout(foldCopies, 0);
  },
  async replaceLocked(pull, key, carried, also) {
    const before = await loadStored();
    const along = new Set(carried.records.map((r) => r.id));
    const live = pull.books.filter((b) => b.removedAt === null);
    const edits: Record<string, BookEdit> = {};
    for (const b of live) {
      const e = editFromWire(b.edit);
      if (e) edits[b.id] = e;
    }
    const records = [...carried.records, ...live.filter((b) => !along.has(b.id)).map((b) => fromWire(b))];
    const next: LibraryData = {
      records: records.sort((a, b) => b.addedAt - a.addedAt),
      edits: { ...edits, ...carried.edits },
      reads: { ...Object.fromEntries(pull.reads.map((r) => [r.bookId, r.read])), ...carried.reads },
      key,
    };
    await writeStored(next, before, also);
    for (const r of before.records) {
      if (along.has(r.id)) continue;
      forget(r.id);
      await store.del(`file:${r.id}`);
      await store.del(`cover:${r.id}`);
    }
    // Changes this tab hadn't saved belonged to the library being replaced.
    unsaved.forEach((c) => c.done());
    unsaved = [];
    stored = next;
    tell('library');
    show();
  },
  async linked(bookId, ids) {
    await change(
      (d) => ({ records: d.records.map((r) => (r.id === bookId ? { ...r, ...ids } : r)) }),
      [{ type: 'book.files', bookId, fileId: ids.fileId, coverId: ids.coverId ?? null }],
    );
    void sendWaitingAdds();
  },
  cover: (bookId, blob) => storeCover(bookId, blob, false),
  lapsed(ids) {
    if (ids.length === lapsed.size && ids.every((id) => lapsed.has(id))) return;
    lapsed = new Set(ids);
    void store.set('lapsed', ids);
    show();
  },
  notice: (text) => notice?.(text),
};

/** Reads the library for the first time. */
async function firstLoad() {
  // A new browser starts with the bundled samples in development, and empty on the live site.
  if (import.meta.env.DEV && (await store.get('records')) === undefined) await store.save({ records: sampleRecords(Date.now()) });
  stored = await loadStored();
  lapsed = new Set((await store.get<string[]>('lapsed')) ?? []);
  loaded = true;
}

/** Runs a first step until it works, a second after it fails, then longer each time, up to half a minute. */
async function untilDone(step: () => Promise<void>) {
  for (let tries = 0; ; tries += 1) {
    try {
      await step();
      return;
    } catch (err) {
      console.warn('Couldn’t read the library:', err);
      if (tries === 0) report(err, { in: 'library load' });
      if (tries === 2) notice?.('This device can’t read your books just now. Close this page and open it again.');
      await new Promise((r) => window.setTimeout(r, Math.min(30_000, 1000 * 2 ** tries)));
    }
  }
}

/** The places a closing page had no time to save, taken in where they're newer. */
function takeLeftPlaces() {
  for (const [id, left] of Object.entries(takeLeft())) {
    const rec = view.records.find((r) => r.id === id);
    if (!rec) continue;
    const read = laterRead(view.reads[id], left, isSeries(rec));
    if (read !== view.reads[id]) saveRead(id, read);
  }
  // Nothing newer: nothing to wait for.
  if (!unsaved.length) dropLeft();
}

/** The page is closing, and may get no time to save: the last places are kept where that takes none. */
function leaving() {
  if (!unsaved.length || store.wasCleared()) return;
  keepLeft(unsaved.flatMap((c) => c.muts));
  void withData(settleLocked).catch(() => {});
}

async function start() {
  await untilDone(() => withData(firstLoad));
  show();
  takeLeftPlaces();
  onNews((news) => {
    if (news === 'reset') window.location.reload();
    if (news !== 'library') return;
    void withData(async () => {
      const next = await loadStored();
      forgetGone(stored, next);
      stored = next;
      show();
    }).catch((err) => { console.warn('Couldn’t read the library again:', err); });
  });
  // Leaving the page: save what's waiting rather than wait for the timer.
  window.addEventListener('pagehide', leaving);
  void startSync(host);
}

/** Books this library holds, as opposed to preview placeholders. */
const holds = (id: string) => view.records.some((r) => r.id === id);

async function storeCover(id: string, cover: Blob, upload: boolean) {
  await store.set(`cover:${id}`, cover);
  noCover.delete(id);
  for (const old of [covers[id], justRead[id]]) if (old) URL.revokeObjectURL(old);
  covers = without(covers, id);
  justRead = without(justRead, id);
  await change((d) => ({ records: d.records.map((r) => (r.id === id ? withCoverKept(r, upload) : r)) }), [], { uploads: upload ? [id] : [] });
}

/** Says that a book's file is only in this page, for want of room. Its library with a key sends it on from here. */
function sayNotKept() {
  let then = 'It’s only here until this page closes.';
  if (view.key) then = 'Leave this page open until it’s synced.';
  notice?.(`This device couldn’t keep the book: it may be full. ${then}`);
}

async function addBook(rec: BookRecord, blob: Blob | string, cover?: Blob) {
  const first = !view.records.some((r) => r.source === 'file');
  if (!(await store.set(`file:${rec.id}`, blob))) sayNotKept();
  if (cover) {
    // A new cover waits for its own check (shownCover).
    rec = { ...rec, hasCover: true, coverOk: false };
    await store.set(`cover:${rec.id}`, cover);
    noCover.delete(rec.id);
  }
  await change(
    (d) => ({ records: [rec, ...d.records.filter((r) => r.id !== rec.id)] }),
    [{ type: 'book.put', book: toWire(rec) }],
    { uploads: rec.source === 'file' ? [rec.id] : [] },
  );
  // The browser may clear what it holds when it runs low, unless it's asked not to.
  if (first) void navigator.storage?.persist?.().catch(() => {});
}

/**
 * A series from MangaDex: no file, as its pages come from there as they're read. Its cover is kept
 * in this browser only; other devices fetch their own.
 */
async function addRemote(rec: BookRecord, cover?: Blob, also: NewMutation[] = []) {
  if (cover) {
    rec = { ...rec, hasCover: true };
    await store.set(`cover:${rec.id}`, cover);
    noCover.delete(rec.id);
  }
  // Anything sent with it (a list import's ids for it) goes in the same change, so never apart.
  const muts: NewMutation[] = [{ type: 'book.put', book: toWire(rec) }, ...also];
  await change((d) => ({ records: [rec, ...d.records.filter((r) => r.id !== rec.id)] }), muts);
}

/** What a list import found or the reader checked (features/lists), queued with the library's other changes. */
function queueTrackers(muts: NewMutation[]): Promise<void> {
  return change(() => ({}), muts);
}

/** Reads a remote book from another address: a series in another language. It opens afresh. */
function setRemoteUrl(id: string, url: string) {
  const rec = view.records.find((r) => r.id === id);
  if (!rec || rec.source !== 'remote' || rec.url === url) return;
  forget(id);
  put({ ...rec, url });
}

/**
 * A cover found when a book is opened. Uploaded books send it to the server too; copies of shared
 * books don't, since the file is the sharer's.
 */
async function setCover(id: string, cover: Blob) {
  const rec = view.records.find((r) => r.id === id);
  await storeCover(id, cover, rec?.source === 'file' && !rec.origin);
}

/**
 * Starting a book from someone's shared library (or adding it) puts a copy of it in this library,
 * pointing at the sharer's file, with its own place, colour and card, and shared here too until the
 * reader says otherwise (not shared when Add to's Personal tick makes it). A copy of a copy goes by the first book, so a book is only ever in a
 * library once: starting it again, from anyone's library, finds the one here. A shared series from
 * a catalogue is read from there, as the sharer reads it, and found here however it came in.
 */
async function startShelfBook(entry: BookRecord, shared = true): Promise<BookRecord> {
  const first = entry.origin ?? entry.id;
  const had = view.records.find((r) => r.id === first || r.origin === first);
  if (had) return had;
  const series = remoteOf(entry.url);
  if (series) {
    const same = view.records.find((r) => r.source === 'remote' && remoteOf(r.url)?.key === series.key);
    if (same) return same;
  }
  let source: BookRecord['source'] = 'file';
  if (series) source = 'remote';
  const now = Date.now();
  const cover = await shelfCover(entry.id);
  const copy: BookRecord = {
    id: newId(),
    title: entry.title,
    author: entry.author,
    format: entry.format,
    source,
    ...(series ? { url: entry.url } : {}),
    shared,
    addedAt: now,
    words: entry.words,
    color: nextColor(),
    hasCover: !!cover,
    progress: 0,
    line: entry.line,
    lastOpened: now,
    ...(entry.fileId ? { fileId: entry.fileId } : {}),
    ...(entry.coverId ? { coverId: entry.coverId } : {}),
    origin: first,
    ...(entry.series ? { series: entry.series, seriesIndex: entry.seriesIndex } : {}),
    // The sharer's genre is the one it comes with; the reader can pick their own.
    ...(entry.genre ? { genre: entry.genre } : {}),
    ...(entry.adult !== undefined ? { adult: entry.adult } : {}),
  };
  if (cover) {
    await store.set(`cover:${copy.id}`, cover);
    noCover.delete(copy.id);
  }
  await change((d) => ({ records: [copy, ...d.records] }), [{ type: 'book.put', book: toWire(copy) }]);
  return copy;
}

const isOpen = (id: string) => window.location.hash === `#/read/${encodeURIComponent(id)}`;

/**
 * Copies of one shared book made on two devices before either had heard of the other's: each kept
 * its own place. The first made stays, with the later place, the words read and the mark of both,
 * and its card edits over the other's; the other goes. Every device picks the same one.
 */
export function foldCopies() {
  const firsts = new Map<string, BookRecord>();
  const order = [...view.records].sort((a, b) => a.addedAt - b.addedAt || (a.id < b.id ? -1 : 1));
  for (const r of order) {
    if (!r.origin) continue;
    const keep = firsts.get(r.origin);
    if (!keep) {
      firsts.set(r.origin, r);
      continue;
    }
    // Either open in the reader here: they fold at a pull after it closes.
    if (isOpen(keep.id) || isOpen(r.id)) continue;
    const mine = view.reads[keep.id];
    const theirs = view.reads[r.id];
    if (theirs) {
      let later = theirs;
      if (mine && mine.lastOpened >= theirs.lastOpened) later = mine;
      const mark = laterMark(mine?.mark, theirs.mark, isSeries(keep));
      saveRead(keep.id, { ...later, wordsRead: Math.max(mine?.wordsRead ?? 0, theirs.wordsRead ?? 0), ...(mark ? { mark } : {}) });
    }
    const edit = view.edits[r.id];
    if (edit) editBook(keep.id, { ...edit, ...view.edits[keep.id] });
    void removeBook(r.id);
  }
}

/** Deletes a book from this browser and returns everything needed to put it back. */
async function removeBook(id: string): Promise<RemovedBook | null> {
  const index = view.records.findIndex((r) => r.id === id);
  if (index < 0) return null;
  const removed: RemovedBook = {
    rec: view.records[index],
    index,
    data: await store.get<Blob | string>(`file:${id}`),
    cover: await store.get<Blob>(`cover:${id}`),
    read: view.reads[id],
    edit: view.edits[id],
  };
  await store.del(`file:${id}`);
  await store.del(`cover:${id}`);
  await change(
    (d) => ({ records: d.records.filter((r) => r.id !== id), reads: without(d.reads, id), edits: without(d.edits, id) }),
    [{ type: 'book.remove', bookId: id }],
  );
  return removed;
}

/** Puts a removed book back where it was, with its place, name and colour. */
async function restoreBook(r: RemovedBook) {
  const id = r.rec.id;
  if (holds(id)) return;
  if (r.data !== undefined) await store.set(`file:${id}`, r.data);
  if (r.cover) await store.set(`cover:${id}`, r.cover);
  await change(
    (d) => {
      if (d.records.some((x) => x.id === id)) return {};
      const records = [...d.records];
      records.splice(Math.min(r.index, records.length), 0, r.rec);
      return {
        records,
        reads: r.read ? { ...d.reads, [id]: r.read } : d.reads,
        edits: r.edit ? { ...d.edits, [id]: r.edit } : d.edits,
      };
    },
    [{ type: 'book.restore', bookId: id }],
  );
}

/** The colour the next book added gets. Only the colour each book was given counts, not recolours. */
/** A colour for a new book, from those the library uses least, counting `taken` too (books still being added). */
function nextColor(taken: string[] = []) {
  return pickColor([...view.records.filter((r) => r.source !== 'placeholder').map((r) => normColor(r.color, r.title)), ...taken]);
}

/** Seconds spent reading a book, added to today's count and sent as this browser's share. */
function addReadTime(id: string, seconds: number) {
  if (!holds(id) || seconds <= 0) return;
  withData(async () => queueLocked([await countLocked(id, seconds)])).catch((err) => {
    console.warn('Couldn’t save reading time:', err);
  });
}

/** Reading positions change often, so they're saved at most every 400 ms. */
function saveRead(id: string, read: ReadState) {
  void change((d) => ({ reads: { ...d.reads, [id]: read } }), holds(id) ? [{ type: 'read.put', bookId: id, read }] : [], { wait: 400 });
}

/**
 * The place and mark as the reader reads on. A paused or dropped series read a chapter further is
 * being read again, on the reader's lists too.
 */
export function saveReading(id: string, read: ReadState) {
  const was = view.reads[id]?.mark;
  saveRead(id, read);
  const rec = view.records.find((r) => r.id === id);
  if (!rec || !isSeries(rec)) return;
  const edit = readOnStatus(view.edits[id]?.status, was, read.mark);
  if (edit !== null) editBook(id, edit);
}

/** How far books were before they were marked finished here, so taking it back puts them back. */
const beforeFinished = new Map<string, MarkPlace>();

/**
 * Marks a book read to the end, or takes it back. The mark moves (books/mark.ts), not the place
 * it's open at, so it still opens where it was left, and keeps its place among the others. A mark
 * only goes forward, on every device, so taking it back is a new reading: from how far it was, if
 * it was marked finished here, or from where it's open, or from the start when that's its end.
 * `card` is what its card shows, for a book never opened here.
 */
export function setFinished(id: string, finished: boolean, card: Pick<ReadState, 'progress' | 'line' | 'lastOpened'>) {
  const r: ReadState = view.reads[id] ?? { progress: card.progress, line: card.line, lastOpened: card.lastOpened };
  const at: MarkPlace = { pos: r.pos ?? { section: 0, block: 0, offset: 0 }, progress: r.progress, line: r.line };
  if (finished) {
    const was = r.mark ?? at;
    if (was.progress < 1) beforeFinished.set(id, was);
    const rec = view.records.find((x) => x.id === id);
    saveRead(id, { ...r, mark: finishedMark(r.mark, at, rec !== undefined && isSeries(rec)) });
    finishOnLists(id, true);
    return;
  }
  const back = beforeFinished.get(id) ?? (at.progress < 1 ? at : { pos: { section: 0, block: 0, offset: 0 }, progress: 0, line: '' });
  beforeFinished.delete(id);
  saveRead(id, { ...r, mark: { ...back, n: (r.mark?.n ?? 0) + 1 } });
  finishOnLists(id, false);
}

/** A series marked finished, or taken back, says so on the reader's lists. Books have no list. */
function finishOnLists(id: string, finished: boolean) {
  const rec = view.records.find((x) => x.id === id);
  if (!rec || !isSeries(rec)) return;
  const edit = finishedStatus(view.edits[id]?.status, finished);
  if (edit !== null) editBook(id, edit);
}

/**
 * Shares one of the reader's books with everyone who has their key, or stops. It stays in My books
 * either way, and anyone who read far enough into it (KEEP_WORDS) keeps their copy.
 */
function setShared(id: string, shared: boolean) {
  const rec = view.records.find((r) => r.id === id);
  if (!rec || rec.shared === shared) return;
  put({ ...rec, shared });
}

/** Takes a shared book out of the reader's own books while it stays in their shared library, or puts it back. */
function setSharedOnly(id: string, sharedOnly: boolean) {
  const rec = view.records.find((r) => r.id === id);
  if (!rec || !!rec.sharedOnly === sharedOnly) return;
  const next = { ...rec };
  if (sharedOnly) next.sharedOnly = true;
  else delete next.sharedOnly;
  put(next);
}

const sendWaitingAdds = () =>
  sendSharedAdds((id) => view.records.find((r) => r.id === id), (text) => notice?.(text)).catch((err) => {
    console.warn('Couldn’t send the books waiting for shared libraries:', err);
  });

/** Sends a book of the reader's to the shared libraries they picked, as shared and out of their own books. */
async function addToShared(rec: BookRecord, tokens: string[]) {
  setShared(rec.id, true);
  setSharedOnly(rec.id, true);
  await queueSharedAdd(rec.id, tokens);
  void sendWaitingAdds();
}

function put(next: BookRecord) {
  void change((d) => ({ records: d.records.map((r) => (r.id === next.id ? next : r)) }), [{ type: 'book.put', book: toWire(next) }]);
}

/** Rename, recolour or favourite a book. Works for placeholders too, so previews can be styled. */
function editBook(id: string, patch: BookEdit) {
  void change(
    (d) => ({ edits: { ...d.edits, [id]: { ...d.edits[id], ...patch } } }),
    holds(id) ? [{ type: 'edit.put', bookId: id, edit: editToWire(patch) }] : [],
  );
}

/** The library's first key: from here on it syncs. */
async function setKey(key: string) {
  await change(() => ({ key }));
  await adopt();
}

/** The key being made in this tab, so a second ask at once waits for the same one. */
let makingKey: Promise<string | null> | null = null;

/**
 * Gives a library with no key its first one. Another tab may have saved one first: that one stays,
 * so this browser never has two. Two asks at once in this tab share one: both wait until it's set
 * up. Returns the key only if this tab made it.
 */
export function makeKey(): Promise<string | null> {
  if (!makingKey) {
    makingKey = makeKeyNow().finally(() => {
      makingKey = null;
    });
  }
  return makingKey;
}

async function makeKeyNow(): Promise<string | null> {
  const key = newLibraryKey();
  await change((d) => {
    if (d.key) return {};
    return { key };
  });
  if (stored.key !== key) return null;
  await adopt();
  return key;
}

/**
 * After a login: books this browser holds without a key get one first, so the account can take
 * them over instead of their being replaced (data/sync.ts enterAccount).
 */
async function joinAccount(claim?: boolean) {
  if (!view.key && view.records.some((r) => r.source === 'file' || r.source === 'sample' || r.source === 'remote')) await makeKey();
  return enterAccount(claim);
}

async function reset() {
  // Under the lock, so no save of any tab is halfway; none starts after it (lib/store.ts).
  await withData(() => store.clear());
  // The keyboard's shortcuts are this device's, not the library's: they stay (features/keys).
  clearLocal([KEYS_STORE, LIFE]);
  tell('reset');
  window.location.hash = '';
  window.location.reload();
}

const subscribe = (fn: () => void) => {
  subscribers.add(fn);
  return () => { subscribers.delete(fn); };
};
const getView = () => view;

const ACTIONS = { nextColor, addBook, addRemote, queueTrackers, setRemoteUrl, setCover, startShelfBook, removeBook, restoreBook, saveRead, saveReading, setFinished, addReadTime, editBook, setShared, setSharedOnly, addToShared, setKey, makeKey, joinAccount, reset };

export function useLibrary(opts: { onNotice?: (text: string) => void } = {}) {
  const { onNotice } = opts;
  useEffect(() => { notice = onNotice; }, [onNotice]);
  useEffect(() => {
    started ??= start().then(sendWaitingAdds);
  }, []);
  const state = useSyncExternalStore(subscribe, getView);
  // One object until the library changes, so what's made from it isn't made anew at every render.
  return useMemo(() => ({ ...state, ...ACTIONS }), [state]);
}

export type Library = ReturnType<typeof useLibrary>;

/** One of the reader's own books as the library has it now, outside React. */
export const recordNow = (id: string): BookRecord | undefined => view.records.find((r) => r.id === id);

/** Lines saved by earlier builds when a position sat on an untitled page. */
const UNTITLED = /^(Section \d+|Cover|Illustration|Opening|Part \d+)$/;

export function withReading(
  rec: BookRecord,
  reads: Record<string, ReadState>,
  covers: Record<string, string>,
  edits: Record<string, BookEdit>,
): ShelfItem {
  const r = reads[rec.id];
  const e = edits[rec.id] ?? {};
  const title = e.title?.trim() || rec.title;
  const series = e.series !== undefined ? e.series.trim() || undefined : rec.series;
  return {
    ...rec,
    title,
    series,
    seriesIndex: series ? e.seriesIndex ?? rec.seriesIndex : undefined,
    genre: e.genre !== undefined ? e.genre || undefined : rec.genre,
    addedGenre: rec.genre,
    ...(e.series !== undefined || e.genre !== undefined ? { own: { series: e.series !== undefined, genre: e.genre !== undefined } } : {}),
    color: normColor(e.color ?? rec.color, rec.title),
    ownColor: e.color !== undefined,
    ...(e.status !== undefined ? { status: e.status } : {}),
    favorite: !!e.favorite,
    ai: !!e.ai,
    aiElsewhere: !!e.aiElsewhere,
    tracked: e.track !== false,
    // The reader's own 18+ mark over the one it has.
    ...(e.adult !== undefined ? { adult: e.adult } : {}),
    opened: !!r,
    coverUrl: shownCover(rec, covers),
    // How far it's really read, not a page jumped ahead to (books/mark.ts).
    progress: r && rec.source !== 'placeholder' ? (r.mark ?? r).progress : rec.progress,
    line: r && rec.source !== 'placeholder' && (r.mark ?? r).line && !UNTITLED.test((r.mark ?? r).line) ? (r.mark ?? r).line : rec.line,
    lastOpened: r ? r.lastOpened : rec.lastOpened,
    words: r?.words ?? rec.words,
  };
}
