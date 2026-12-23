import { useEffect, useState } from 'react';
import { normalizeKey } from '@breader/shared/key';
import { SYNC } from '@breader/shared/limits';
import type { AccountResponse, Book, LibraryResponse, Mutation, NewMutation, PullResponse, PushResponse, SyncedBook, UploadRequest, UploadResponse } from '@breader/shared/protocol';
import type { BookEdit, BookRecord, Format, ReadState } from '../books/types';
import { api, ApiError, OfflineError, type ApiBase } from '../lib/api';
import { cutText } from '../lib/cutText';
import { putFile, UploadError } from '../lib/putFile';
import { report } from '../lib/report';
import { tokenForFile } from './shelf';
import { Cleared, readLocal, store } from '../lib/store';
import { onNews, tell, withData, withSync } from '../lib/tabs';
import { allCountsLocked } from './readTime';

/*
 * The browser stays the first place anything is saved (backend design §6). Once a library has a
 * key, every change is also written to an outbox here and pushed to the server, which is where
 * browsers meet. Pulls bring back what other browsers did.
 *
 *   push   3 s after a change (at most 20 s while changes keep coming), when the tab is hidden,
 *          and when the connection returns
 *   pull   on start, on focus, after every push (one that failed too), and every 2 minutes while open
 *
 * Every tab of this browser shares one outbox, kept in IndexedDB and only changed under the data
 * lock, and only one tab syncs at a time (lib/tabs.ts).
 *
 * If the server loses changes it had already taken (it was restored from a backup), its timeline
 * changes, or its rev drops below one this browser pulled. The browser then sends everything it
 * holds again, files included, before it takes anything from the server.
 *
 * Every request says which library this browser holds. When the session is on another one (a move
 * that stopped half way), the server refuses it, and the browser opens its own again (openOwn).
 */

interface SyncState {
  libraryId: string | null;
  clientId: string;
  nextId: number;
  /** Highest library revision this browser has pulled. */
  rev: number;
  /** The server's sync timeline at the last pull. */
  timeline?: string;
  /** The FIELDS this browser last pulled with; none before they were counted. */
  fields?: number;
  registered: boolean;
  /** The whole library still has to be queued: set when a library first gets its key. */
  needsSnapshot: boolean;
  /** The snapshot is a resend to a server that lost changes: every file is checked again too. */
  resend?: boolean;
  outbox: Mutation[];
  /** Book ids whose file or cover hasn't reached the server yet. */
  uploads: string[];
  /** Of those, books to ask about again although they have a file id: the server may have lost it. */
  recheck?: string[];
  /** Of those, books whose upload failed, by id: how many times, and when it's tried again. */
  waits?: Record<string, { tries: number; until: number }>;
  /** Books the server wouldn't take the card of. */
  refused?: string[];
  /** Books removed here recently, so a resend can remove them again. */
  removed?: Array<{ id: string; at: number }>;
}

export interface LibraryData {
  records: BookRecord[];
  reads: Record<string, ReadState>;
  edits: Record<string, BookEdit>;
  key: string | null;
}

/** Books only this browser has, on their way into the library it's opening (carry). */
export interface Carried {
  records: BookRecord[];
  reads: Record<string, ReadState>;
  edits: Record<string, BookEdit>;
}

/**
 * The library's side of sync (data/useLibrary.ts). Methods ending in Locked are called with the
 * data lock held and must not take it again.
 */
export interface SyncHost {
  /** The library as this tab shows it. */
  snapshot(): LibraryData;
  /** Saves this tab's unsaved changes, queueing them here, and returns the library as stored. */
  settleLocked(): Promise<LibraryData>;
  /** Merges a pull into the stored library. `pending` are changes the server hasn't seen yet; they win. */
  applyLocked(pull: PullResponse, pending: Mutation[]): Promise<void>;
  /**
   * Replaces the library with the one a key or a login opened, but for the books carried along.
   * `also` is saved with it, all or nothing.
   */
  replaceLocked(pull: PullResponse, key: string | null, carried: Carried, also: Record<string, unknown>): Promise<void>;
  /** Copies of shared books that lapsed: read too little of to keep, and no longer shared (PullResponse). */
  lapsed(ids: string[]): void;
  /** A book's file (and cover) reached the server: note their ids, and tell the server. */
  linked(bookId: string, ids: { fileId: string; coverId?: string }): Promise<void>;
  cover(bookId: string, blob: Blob): Promise<void>;
  notice(text: string): void;
}

export interface SyncStatus {
  state: 'off' | 'syncing' | 'synced' | 'offline' | 'error';
  pending: number;
  lastSynced: number | null;
  /** A first sync has ended since the page loaded, whatever came of it: what the server had is in. */
  tried: boolean;
  message?: string;
  via: ApiBase;
}

const KEY = 'sync';
const SETTINGS = 'breader.reader.v1';
const MIME: Record<Format, string> = {
  EPUB: 'application/epub+zip',
  PDF: 'application/pdf',
  TXT: 'text/plain',
  Text: 'text/plain',
  MD: 'text/markdown',
  CBZ: 'application/vnd.comicbook+zip',
};
const COVER_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const DAY = 86_400_000;
const MINUTE = 60_000;
/** A failed upload is tried again after 2 minutes, then twice as long each time, 6 hours at most. */
const waitAfter = (tries: number) => Math.min(360 * MINUTE, MINUTE * 2 ** tries);
/** After this many uploads in a row fail, the rest wait for the next sync: storage itself may be away. */
const FAILS_IN_A_ROW = 2;
/**
 * Raised when the pull gains a field that an older app drops (18+ marks, languages). The server
 * ships before the app, so a tab still on the old app may pull a book's new field and lose it; a
 * browser that last pulled with a lower number pulls its whole library once, to have them.
 * 2: covers this browser fetched were kept as waiting for their check (2026-11-26 to 2026-12-04),
 * which hid them here for good; a fresh pull gives every book the server's word again.
 * 3: where a series is on the reader's list (edit.status), brought in from AniList or MyAnimeList.
 * 4: a series kept off the reader's connected trackers (edit.track).
 */
export const FIELDS = 4;

const fresh = (libraryId: string | null = null): SyncState => ({
  libraryId,
  clientId: crypto.randomUUID(),
  nextId: 1,
  rev: 0,
  registered: false,
  needsSnapshot: false,
  outbox: [],
  uploads: [],
});

/** The sync starts over: the server lost changes this browser sent, or this browser's library has another id. */
class Resend extends Error {}

let host: SyncHost | null = null;
let flushing: Promise<void> | null = null;
let timer = 0;
let firstQueued = 0;
/** The state as last read or written, for the status line only. */
let seen: SyncState = fresh();
/**
 * This browser's library was moved into an account from another browser: the server takes no
 * more changes for it, so what is still waiting here can't be sent, and needn't hold up a login.
 */
let movedAway = false;

let status: SyncStatus = { state: 'off', pending: 0, lastSynced: null, tried: false, via: api.via };
const watchers = new Set<(s: SyncStatus) => void>();
function setStatus(next: Partial<SyncStatus>) {
  status = { ...status, ...next, pending: seen.outbox.length + seen.uploads.length, via: api.via };
  watchers.forEach((w) => w(status));
}
api.onVia(() => setStatus({}));
/** The last sync got no good answer: the server can't be reached, or failed. */
export const serverAway = () => status.state === 'offline' || status.state === 'error';

async function load(): Promise<SyncState> {
  return { ...fresh(), ...(await store.get<SyncState>(KEY)) };
}

async function save(s: SyncState) {
  await store.save({ [KEY]: s });
  seen = s;
  setStatus({});
  tell('sync');
}

/** Reads the sync state as stored. */
const read = () => withData(load);

/** Changes the sync state as stored. */
const update = <T>(fn: (s: SyncState) => T) =>
  withData(async () => {
    const s = await load();
    const out = fn(s);
    await save(s);
    return out;
  });

/* ---- Wire format ---- */

export function toWire(r: BookRecord): Book {
  return {
    id: r.id,
    title: cutText(r.title, 500),
    author: cutText(r.author, 300),
    format: r.format,
    source: r.source === 'sample' || r.source === 'remote' ? r.source : 'file',
    ...((r.source === 'sample' || r.source === 'remote') && r.url ? { url: r.url } : {}),
    shared: r.shared,
    ...(r.sharedOnly ? { sharedOnly: true } : {}),
    addedAt: Math.round(r.addedAt),
    words: Math.round(r.words),
    color: r.color,
    hasCover: !!r.hasCover,
    progress: Math.min(1, Math.max(0, r.progress)),
    line: cutText(r.line, 1000),
    lastOpened: Math.round(r.lastOpened),
    fileId: r.fileId ?? null,
    coverId: r.coverId ?? null,
    ...(r.origin ? { origin: r.origin } : {}),
    ...(r.series ? { series: cutText(r.series, 300) } : {}),
    ...(r.seriesIndex !== undefined ? { seriesIndex: r.seriesIndex } : {}),
    ...(r.genre ? { genre: r.genre } : {}),
    ...(r.adult !== undefined ? { adult: r.adult } : {}),
  };
}

/**
 * The book's language: the server's, else what this browser had for the same file, as a server on
 * an older release sends none. A new file has none until it's told.
 */
function langOf(b: Pick<SyncedBook, 'lang' | 'fileId'>, local?: BookRecord): { lang?: string } {
  if (b.lang) return { lang: b.lang };
  if (!local?.lang) return {};
  if (b.fileId && b.fileId !== local.fileId) return {};
  return { lang: local.lang };
}

export function fromWire(b: SyncedBook, local?: BookRecord): BookRecord {
  return {
    id: b.id,
    title: b.title,
    author: b.author,
    format: b.format,
    source: b.source,
    ...(b.url ? { url: b.url } : {}),
    shared: b.shared,
    ...(b.sharedOnly ? { sharedOnly: true } : {}),
    addedAt: b.addedAt,
    words: b.words,
    color: b.color,
    // Means "this browser holds the cover"; covers stored on the server arrive by coverId.
    hasCover: !!local?.hasCover,
    progress: b.progress,
    line: b.line,
    lastOpened: b.lastOpened,
    fileId: b.fileId ?? local?.fileId,
    coverId: b.coverId ?? local?.coverId,
    ...(b.coverOk !== undefined ? { coverOk: b.coverOk } : {}),
    ...langOf(b, local),
    ...(b.origin ?? local?.origin ? { origin: b.origin ?? local?.origin } : {}),
    ...(b.series ? { series: b.series } : {}),
    ...(b.seriesIndex != null ? { seriesIndex: b.seriesIndex } : {}),
    ...(b.genre ? { genre: b.genre } : {}),
    ...adultFromWire(b, local),
  };
}

/** Whether it's 18+: the server's word, or this browser's until the server has one. */
function adultFromWire(b: SyncedBook, local?: BookRecord): { adult?: boolean } {
  if (b.adult !== undefined) return { adult: b.adult };
  if (local?.adult !== undefined) return { adult: local.adult };
  return {};
}

export function editFromWire(e: SyncedBook['edit']): BookEdit | null {
  const out: BookEdit = {};
  if (e.title) out.title = e.title;
  if (e.color) out.color = e.color;
  if (e.favorite) out.favorite = true;
  if (e.series != null) out.series = e.series;
  if (e.seriesIndex != null) out.seriesIndex = e.seriesIndex;
  if (e.genre != null) out.genre = e.genre;
  if (e.ai) out.ai = true;
  if (e.adult != null) out.adult = e.adult;
  if (e.status != null) out.status = e.status;
  if (e.track === false) out.track = false;
  if (e.aiElsewhere) out.aiElsewhere = true;
  return Object.keys(out).length ? out : null;
}

const unit = (n: number) => Math.min(1, Math.max(0, n));
export const readToWire = (r: ReadState): ReadState => ({
  ...r,
  line: cutText(r.line ?? '', 1000),
  progress: unit(r.progress),
  lastOpened: Math.round(r.lastOpened),
  ...(r.mark ? { mark: { ...r.mark, line: cutText(r.mark.line ?? '', 1000), progress: unit(r.mark.progress) } } : {}),
});

/* ---- Recording changes ---- */

/** Adds one change to the outbox, dropping ones it supersedes. */
function enqueue(s: SyncState, m: NewMutation) {
  // Only the latest reading place, card edit and settings matter; drop superseded ones.
  if (m.type === 'read.put') {
    const { bookId } = m;
    s.outbox = s.outbox.filter((x) => !(x.type === 'read.put' && x.bookId === bookId));
    m = { ...m, read: readToWire(m.read) };
  } else if (m.type === 'edit.put') {
    const { bookId } = m;
    const prev = s.outbox.find((x) => x.type === 'edit.put' && x.bookId === bookId);
    if (prev && prev.type === 'edit.put') {
      m = { ...m, edit: { ...prev.edit, ...m.edit } };
      s.outbox = s.outbox.filter((x) => x !== prev);
    }
  } else if (m.type === 'settings.put') {
    s.outbox = s.outbox.filter((x) => x.type !== 'settings.put');
  } else if (m.type === 'voice.put') {
    const { id } = m.voice;
    s.outbox = s.outbox.filter((x) => !(x.type === 'voice.put' && x.voice.id === id));
  } else if (m.type === 'voice.use') {
    const { voiceId } = m;
    s.outbox = s.outbox.filter((x) => !(x.type === 'voice.use' && x.voiceId === voiceId));
  } else if (m.type === 'time.put') {
    const { bookId, day, device } = m;
    s.outbox = s.outbox.filter((x) => !(x.type === 'time.put' && x.bookId === bookId && x.day === day && x.device === device));
  }
  if (m.type === 'book.remove' || m.type === 'book.restore') {
    const { bookId } = m;
    const now = Date.now();
    s.removed = (s.removed ?? []).filter((r) => r.id !== bookId && now - r.at < SYNC.tombstoneDays * DAY);
    if (m.type === 'book.remove') s.removed.push({ id: bookId, at: now });
  }
  s.outbox.push({ ...m, id: s.nextId++ } as Mutation);
}

/**
 * Queues changes for the server, and books whose file should be stored there. Call with the data
 * lock held: the library saves a change and queues it in one step, so no tab sees one without the
 * other. Does nothing until this browser's library has a key.
 */
export async function queueLocked(muts: NewMutation[], uploads: string[] = []) {
  if (!muts.length && !uploads.length) return;
  const s = await load();
  if (!s.libraryId) return;
  // A snapshot still to come carries these changes with it, but for what a list import found: the
  // library can't make those again.
  if (s.needsSnapshot) {
    muts = muts.filter(isTracker);
    uploads = [];
  }
  if (!muts.length && !uploads.length) return;
  for (const m of muts) enqueue(s, m);
  for (const id of uploads) if (!s.uploads.includes(id)) s.uploads.push(id);
  await save(s);
  schedule();
}

/** What a list import found or the reader checked (features/lists): no other change carries it. */
function isTracker(m: NewMutation): boolean {
  return m.type === 'tracker.put' || m.type === 'tracker.checked';
}

/** The books whose list ids or check haven't reached the server yet, from every tab. */
export async function trackersWaiting(): Promise<{ found: Set<string>; checked: Set<string> }> {
  const found = new Set<string>();
  const checked = new Set<string>();
  for (const m of (await read()).outbox) {
    if (m.type === 'tracker.put') {
      for (const s of m.series) found.add(s.bookId);
    }
    if (m.type === 'tracker.checked') checked.add(m.bookId);
  }
  return { found, checked };
}

/** Queue one change for the server. */
export function record(m: NewMutation) {
  withData(() => queueLocked([m])).catch((err) => {
    if (err instanceof Cleared) return;
    console.warn('Couldn’t queue a change:', err);
    window.setTimeout(() => record(m), 5000);
  });
}

/** This browser's library just got its key: from now on everything it holds syncs. */
export async function adopt() {
  await withData(() => save({ ...fresh(crypto.randomUUID()), needsSnapshot: true }));
  schedule(0);
}

/** Everything the reader changed on a card, as one change. */
const wholeEdit = (bookId: string, e: BookEdit): NewMutation => ({
  type: 'edit.put',
  bookId,
  edit: {
    title: e.title?.trim() || null,
    color: e.color ?? null,
    favorite: !!e.favorite,
    series: e.series ?? null,
    seriesIndex: e.seriesIndex ?? null,
    genre: e.genre ?? null,
    ai: !!e.ai,
    adult: e.adult ?? null,
    status: e.status ?? null,
    track: e.track === false ? false : null,
  },
});

/**
 * Queue the whole library: every book, reading place, card edit and the reader settings. On a
 * resend, books go without their file ids (the server keeps the ones it has), removals go again,
 * and every file is checked: the server may have lost the rows but not the files, or both.
 */
async function queueSnapshotLocked() {
  if (!(await load()).needsSnapshot) return;
  const { records, reads, edits } = await host!.settleLocked();
  const s = await load();
  const resend = !!s.resend;
  const mine = records.filter((r) => r.source === 'file' || r.source === 'sample' || r.source === 'remote');
  const ids = new Set(mine.map((r) => r.id));
  // Copies of shared books keep pointing at the sharer's file: there's nothing of theirs to send.
  const muts: NewMutation[] = mine.map((r) => ({ type: 'book.put', book: resend && !r.origin ? { ...toWire(r), fileId: null, coverId: null } : toWire(r) }));
  for (const [bookId, read] of Object.entries(reads)) if (ids.has(bookId)) muts.push({ type: 'read.put', bookId, read: readToWire(read) });
  for (const [bookId, e] of Object.entries(edits)) {
    if (ids.has(bookId)) muts.push(wholeEdit(bookId, e));
  }
  const prefs = readLocal<Record<string, unknown> | null>(SETTINGS, null);
  if (prefs) muts.push({ type: 'settings.put', prefs });
  muts.push(...(await allCountsLocked(ids)));
  if (resend) for (const r of s.removed ?? []) if (!ids.has(r.id)) muts.push({ type: 'book.remove', bookId: r.id });
  // What a list import found stays: the library can't make it again.
  const found = s.outbox.filter(isTracker);
  s.outbox = [...muts, ...found].map((m) => ({ ...m, id: s.nextId++ }) as Mutation);
  const files = mine.filter((r) => r.source === 'file' && !r.origin);
  s.uploads = (resend ? files : files.filter((r) => !r.fileId || (r.hasCover && !r.coverId))).map((r) => r.id);
  s.recheck = resend ? files.map((r) => r.id) : [];
  // Each file is tried now, and one of a book no longer here holds up nothing.
  s.waits = {};
  s.needsSnapshot = false;
  s.resend = false;
  await save(s);
}

/** Sends everything this browser holds again, before taking anything from the server. */
async function startResend(timeline?: string) {
  console.warn('The server lost changes this browser had sent, so Breader is sending everything again.');
  await update((s) => {
    s.needsSnapshot = true;
    s.resend = true;
    s.rev = 0;
    s.timeline = timeline;
  });
}

/** The server has lost changes this browser already had from it. */
const lost = (s: SyncState, res: { rev: number; timeline?: string }) =>
  (!!s.timeline && !!res.timeline && res.timeline !== s.timeline) || res.rev < s.rev;

function schedule(delay = 3000) {
  const now = Date.now();
  if (!firstQueued) firstQueued = now;
  window.clearTimeout(timer);
  const wait = Math.max(0, Math.min(delay, firstQueued + 20_000 - now));
  timer = window.setTimeout(() => {
    firstQueued = 0;
    void flush();
  }, wait);
}

/* ---- Talking to the server ---- */

async function register() {
  const key = host!.snapshot().key;
  const { libraryId } = await read();
  if (!key || !libraryId) throw new Error('This library has no key yet.');
  let id = libraryId;
  try {
    await api.post<LibraryResponse>('/v1/libraries', { libraryId, key });
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    if (e.code === 'key_taken') {
      // This key was registered before (this browser lost its sync state): carry on with that library.
      const r = await api.post<LibraryResponse>('/v1/session/key', { key });
      id = r.library.id;
    } else if (e.code === 'library_exists') {
      await update((s) => { s.libraryId = crypto.randomUUID(); });
      return register();
    } else throw e;
  }
  await update((s) => {
    s.libraryId = id;
    s.registered = true;
  });
}

/** Runs a request, opening this browser's own library again if its session was lost or is on another one. */
export async function signedIn<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof ApiError) || (e.code !== 'signed_out' && e.code !== 'other_library')) throw e;
    // Breader may still be starting: with no library open there's none to open again.
    if (!host || !(await openOwn())) throw e;
    return fn();
  }
}

/** Opens a session on the library this browser holds. False when neither a key nor a login opens it. */
async function openOwn(): Promise<boolean> {
  const { libraryId } = await read();
  if (!libraryId) return false;
  const key = host!.snapshot().key;
  if (!key) return (await openByLogin()) === libraryId;
  const opened = await openByKey(key);
  if (opened === libraryId) return true;
  // The key is saved with the books, so they're this other id's: the browser goes on as that library.
  await update((s) => {
    s.libraryId = opened;
    s.rev = 0;
    s.timeline = undefined;
  });
  throw new Resend();
}

async function openByKey(key: string): Promise<string> {
  try {
    const r = await api.post<LibraryResponse>('/v1/session/key', { key });
    return r.library.id;
  } catch (e) {
    if (!(e instanceof ApiError) || e.code !== 'unknown_key') throw e;
    // The server no longer knows this library: register it again and send everything.
    await update((s) => {
      s.registered = false;
      s.rev = 0;
      s.timeline = undefined;
      s.needsSnapshot = true;
      s.resend = true;
    });
    throw new Resend();
  }
}

/** Opens the account's library for a browser that holds no key. Null when it isn't logged in. */
async function openByLogin(): Promise<string | null> {
  try {
    // Without a session first: a login takes over a key library's session, and this one isn't ours.
    await api.del('/v1/session');
    const r = await api.post<AccountResponse>('/v1/session/account', { claim: false });
    return r.library?.id ?? null;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

async function pushAll() {
  for (;;) {
    const s = await read();
    const batch = s.outbox.slice(0, SYNC.maxMutations);
    if (!batch.length) return;
    const res = await signedIn(() => api.post<PushResponse>('/v1/sync/push', { clientId: s.clientId, libraryId: s.libraryId, mutations: batch }, 15_000));
    if (lost(s, res)) {
      await startResend(res.timeline);
      throw new Resend();
    }
    await update((cur) => {
      cur.outbox = cur.outbox.filter((m) => m.id > res.lastMutationId);
      const taken = new Set(batch.flatMap((m) => (m.type === 'book.put' ? [m.book.id] : [])));
      cur.refused = (cur.refused ?? []).filter((id) => !taken.has(id));
      for (const r of res.rejected) {
        const m = batch.find((x) => x.id === r.id);
        if (m?.type === 'book.put' && r.code !== 'file_missing') {
          cur.refused.push(m.book.id);
          host!.notice(`“${m.book.title}” stays in this browser only: the server couldn’t take it.`);
          continue;
        }
        // The server no longer has the file this book points at: store it again, and meanwhile
        // send the book without it.
        if (r.code !== 'file_missing' || !m || (m.type !== 'book.put' && m.type !== 'book.files')) continue;
        const bookId = m.type === 'book.put' ? m.book.id : m.bookId;
        if (m.type === 'book.put') enqueue(cur, { type: 'book.put', book: { ...m.book, fileId: null, coverId: null } });
        if (!cur.uploads.includes(bookId)) cur.uploads.push(bookId);
        cur.recheck = [...new Set([...(cur.recheck ?? []), bookId])];
      }
    });
    for (const r of res.rejected) console.warn('The server didn’t take a change:', r);
  }
}

/** Where the next pull starts: from the start once after FIELDS was raised, else after the last. */
export function pullSince(s: Pick<SyncState, 'rev' | 'fields'>): number {
  if ((s.fields ?? 0) < FIELDS) return 0;
  return s.rev;
}

async function pullNow() {
  const s = await read();
  const res = await signedIn(() => api.get<PullResponse>(`/v1/sync/pull?since=${pullSince(s)}&library=${s.libraryId}`));
  if (lost(s, res)) {
    await startResend(res.timeline);
    throw new Resend();
  }
  let settings = false;
  await withData(async () => {
    await host!.settleLocked();
    const cur = await load();
    if (res.books.length || res.reads.length || res.settings || res.full) await host!.applyLocked(res, cur.outbox);
    settings = !!res.settings && !cur.outbox.some((m) => m.type === 'settings.put');
    cur.rev = res.rev;
    cur.fields = FIELDS;
    if (res.timeline) cur.timeline = res.timeline;
    await save(cur);
  });
  if (settings) applySettings(res.settings!);
  if (res.lapsed) host!.lapsed(res.lapsed);
  void fetchCovers(res.books);
}

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

/** Hash, ask, upload straight to storage, confirm. Returns the server's file id. */
async function uploadBlob(blob: Blob, mime: string, kind: UploadRequest['kind']): Promise<string> {
  const sha256 = hex(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
  const { libraryId } = await read();
  const ask = await signedIn(() => api.post<UploadResponse>('/v1/uploads', { sha256, size: blob.size, mime, kind, libraryId }));
  if (ask.status === 'upload' && ask.upload) {
    await putFile(ask.upload.url, ask.upload.headers, blob);
    await signedIn(() => api.post(`/v1/uploads/${ask.fileId}/complete`));
  }
  return ask.fileId;
}

/** Whether this browser's library has a key, and so a place on the server for files. */
export const hasKey = () => !!host?.snapshot().key;

let unsentQueued = false;

/**
 * Once a start: books added here whose file or cover never reached the server (it said no, or the
 * upload was cut off) go back in the queue. Books whose file isn't in this browser are left alone.
 */
async function queueUnsent() {
  if (unsentQueued) return;
  const unsent: string[] = [];
  for (const r of host!.snapshot().records) {
    if (r.source !== 'file' || r.origin) continue;
    const coverMissing = r.hasCover && !r.coverId;
    if (r.fileId && !coverMissing) continue;
    const data = await store.get(`file:${r.id}`);
    if (data === undefined) continue;
    unsent.push(r.id);
  }
  unsentQueued = true;
  if (!unsent.length) return;
  await update((s) => {
    for (const id of unsent) {
      if (!s.uploads.includes(id)) s.uploads.push(id);
    }
  });
}

/** Sends the files waiting. One that fails waits its turn again, and those behind it go on. */
async function uploadAll() {
  let failed = 0;
  for (const id of (await read()).uploads) {
    if (failed === FAILS_IN_A_ROW) return;
    const until = (await read()).waits?.[id]?.until ?? 0;
    if (until > Date.now()) continue;
    try {
      await uploadBook(id);
      failed = 0;
    } catch (e) {
      if (!(e instanceof UploadError)) throw e;
      failed += 1;
      console.warn('An upload failed:', e);
      if (e.status) report(e, { in: 'upload' });
      await update((s) => {
        const tries = (s.waits?.[id]?.tries ?? 0) + 1;
        s.waits = { ...s.waits, [id]: { tries, until: Date.now() + waitAfter(tries) } };
      });
    }
  }
}

/** Nothing of this book waits to be uploaded any more. */
const doneUploading = (id: string) => update((s) => {
  s.uploads = s.uploads.filter((x) => x !== id);
  s.recheck = (s.recheck ?? []).filter((x) => x !== id);
  delete s.waits?.[id];
});

/** Sends one book's file and cover, whichever the server doesn't have. Throws UploadError when storage doesn't take one. */
async function uploadBook(id: string) {
  const rec = host!.snapshot().records.find((r) => r.id === id);
  if (!rec || rec.source !== 'file' || rec.origin) {
    await doneUploading(id);
    return;
  }
  const again = ((await read()).recheck ?? []).includes(id);
  try {
    let fileId = rec.fileId;
    if (!fileId || again) {
      // Asking again costs nothing when the server has the file: it answers "ready".
      const data = await store.get<Blob | string>(`file:${id}`);
      if (data === undefined) {
        if (!fileId) host!.notice(`“${rec.title}” couldn’t be kept in this browser, so it didn’t sync. Remove it and add the file again.`);
        await doneUploading(id);
        return;
      }
      const mime = MIME[rec.format];
      fileId = await uploadBlob(typeof data === 'string' ? new Blob([data], { type: mime }) : data, mime, 'book');
    }
    let coverId = rec.coverId;
    if ((!coverId || again) && rec.hasCover) {
      const cover = await store.get<Blob>(`cover:${id}`);
      if (cover && COVER_TYPES.has(cover.type)) coverId = await uploadBlob(cover, cover.type, 'cover');
    }
    await host!.linked(id, { fileId, coverId });
    await doneUploading(id);
  } catch (e) {
    // Told to wait (429), it stays queued and goes with a later sync. So does one whose session is
    // on another library.
    const refused = e instanceof ApiError && e.status < 500 && e.status !== 429 && e.code !== 'signed_out' && e.code !== 'other_library';
    if (!refused) throw e;
    host!.notice(`“${rec.title}” stays in this browser only. ${e.message}`);
    await doneUploading(id);
  }
}

/** What to say while uploads that failed wait to be tried again; undefined with none. */
async function uploadsWaiting(): Promise<string | undefined> {
  const ids = Object.keys((await read()).waits ?? {});
  if (!ids.length) return undefined;
  if (ids.length > 1) return `${ids.length} books haven’t uploaded yet.`;
  const title = host!.snapshot().records.find((r) => r.id === ids[0])?.title;
  return `“${title ?? 'A book'}” hasn’t uploaded yet.`;
}

async function fetchCovers(books: Array<Pick<SyncedBook, 'id' | 'coverId' | 'removedAt'>>) {
  for (const b of books) {
    if (!b.coverId || b.removedAt) continue;
    try {
      if (await store.get(`cover:${b.id}`)) continue;
      await host!.cover(b.id, await downloadFile(b.coverId));
    } catch {
      /* the next start tries again */
    }
  }
}

function applySettings(prefs: Record<string, unknown>) {
  const next = { ...readLocal<Record<string, unknown>>(SETTINGS, {}), ...prefs };
  try { localStorage.setItem(SETTINGS, JSON.stringify(next)); } catch { /* storage blocked */ }
  window.dispatchEvent(new Event('breader:settings'));
}

/** Push everything queued, upload waiting files, then pull. Safe to call any time, from any tab. */
export function flush(): Promise<void> {
  /** Whether this flush got as far as the library: one that found Breader still starting tried nothing. */
  let ran = false;
  flushing ??= withSync(async () => {
    if (!host) return;
    ran = true;
    // This tab's latest changes join the outbox first. When they can't, their save is tried again by itself.
    try {
      await withData(() => host!.settleLocked());
    } catch {
      setStatus({ state: 'error', message: 'This device couldn’t save your changes.' });
      return;
    }
    if (!(await read()).libraryId) return setStatus({ state: 'off' });
    setStatus({ state: 'syncing' });
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          await withData(queueSnapshotLocked);
          if (!(await read()).registered) await register();
          await queueUnsent();
          let stuck: unknown = null;
          try {
            await pushAll();
            if ((await read()).uploads.length) {
              await uploadAll();
              await pushAll();
            }
          } catch (e) {
            if (e instanceof Resend || e instanceof OfflineError) throw e;
            // This browser's changes can't go just now: what other devices did still comes in.
            stuck = e;
          }
          await pullNow();
          if (stuck) throw stuck;
          break;
        } catch (e) {
          // A resend starts over from the snapshot, once or twice at most.
          if (!(e instanceof Resend) || attempt >= 2) throw e;
        }
      }
      const waiting = await uploadsWaiting();
      setStatus({ state: waiting ? 'error' : 'synced', lastSynced: Date.now(), message: waiting });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'library_moved') movedAway = true;
      if (e instanceof OfflineError) setStatus({ state: 'offline', message: e.message });
      else {
        console.warn('Sync failed:', e);
        if (!(e instanceof ApiError && e.status < 500)) report(e, { in: 'sync' });
        // Any other error is in the browser's own words, which aren't for a reader.
        let message: string | undefined;
        if (e instanceof ApiError) message = e.message;
        setStatus({ state: 'error', message });
      }
    }
  }).finally(() => {
    flushing = null;
    if (ran && !status.tried) setStatus({ tried: true });
  });
  return flushing;
}

/**
 * A stored file's short-lived signed link. A shared book's file (`shelf`) comes through a shared
 * library in the reader's list that has it, which needs no library of their own, and otherwise from
 * this library, whose copies of shared books can read their file while someone shares it, and for
 * good once they're read far enough into.
 */
async function linkTo(fileId: string, shelf: boolean): Promise<{ url: string }> {
  const id = encodeURIComponent(fileId);
  const token = shelf ? tokenForFile(fileId) : null;
  if (token) {
    try {
      return await api.post<{ url: string }>('/v1/shared/link', { token, fileId });
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404) || !host?.snapshot().key) throw e;
    }
  }
  return signedIn(() => api.get<{ url: string }>(`/v1/files/${id}/link`));
}

/** How often a comic on its way back is asked for again, and for how long. */
const COMIC_ASK_MS = 2_000;
const COMIC_WAIT_MS = 5 * 60_000;

/**
 * A comic nobody opened for a while is kept off the file store, and asked for, it's on its way back
 * (server lib/away.ts): asked for again until it's there.
 */
async function linkOnceBack(fileId: string, shelf: boolean): Promise<{ url: string }> {
  const until = Date.now() + COMIC_WAIT_MS;
  for (;;) {
    try {
      return await linkTo(fileId, shelf);
    } catch (e) {
      const coming = e instanceof ApiError && e.code === 'coming_back';
      if (!coming || Date.now() >= until) throw e;
    }
    await new Promise((ok) => setTimeout(ok, COMIC_ASK_MS));
  }
}

/** A stored file, fetched through its link. */
export async function downloadFile(fileId: string, shelf = false): Promise<Blob> {
  const link = await linkOnceBack(fileId, shelf);
  const res = await fetch(link.url);
  if (!res.ok) throw new Error('Breader couldn’t download this book. Try again in a moment.');
  return res.blob();
}

/**
 * Open another library with its key. This browser's own changes are saved to its library first,
 * then its books are replaced by the other library's. Gives back the library this browser is on now.
 */
export async function openWithKey(input: string): Promise<string | null> {
  const key = normalizeKey(input);
  if (!key) throw new ApiError(400, 'bad_key', 'That isn’t a Breader key. Keys look like BRDR-XXXX-XXXX-XXXX-XXXX-XXXX.');
  if (!host) throw new Error('Breader is still starting. Try again in a moment.');
  if (key === host.snapshot().key) {
    await flush();
    return (await read()).libraryId;
  }
  if ((await read()).libraryId) await flush();
  // No tab may sync while the session moves to the other library, or it would push this one's
  // changes there.
  const all = await withSync(async () => {
    if (!(await saved())) throw new Error('Breader couldn’t save this browser’s books to their own library first. Try again when you’re online.');
    const r = await api.post<LibraryResponse>('/v1/session/key', { key });
    return { pull: await swapSafely(r.library.id, key), libraryId: r.library.id };
  });
  opened(all.pull);
  return all.libraryId;
}

/**
 * Everything the reader did to this browser's library is on the server, or has nowhere left to go.
 * Books whose file isn't there come along instead (carry). Call holding the sync lock.
 */
async function saved() {
  const s = await read();
  return !s.libraryId || movedAway || (s.registered && !s.needsSnapshot && !s.outbox.length);
}

/** Whether the server has no copy of one of the reader's books, or may have lost it. */
function onlyHere(r: BookRecord, s: SyncState): boolean {
  if (r.source !== 'file' || r.origin) return false;
  return !r.fileId || (s.recheck ?? []).includes(r.id) || (s.refused ?? []).includes(r.id);
}

/** What clearing this browser would lose: books only it has, by title, and how many other changes. */
export interface Unsaved {
  books: string[];
  changes: number;
}

export async function unsaved(): Promise<Unsaved> {
  if (!host) return { books: [], changes: 0 };
  // With the disk not answering, Log out still asks, by what the last sync counted.
  const s = await read().catch(() => null);
  if (!s) return { books: [], changes: status.pending };
  const { records, edits } = host.snapshot();
  const here = records.filter((r) => onlyHere(r, s));
  const ids = new Set(here.map((r) => r.id));
  const changes = s.outbox.length + s.uploads.filter((id) => !ids.has(id)).length;
  return { books: here.map((r) => edits[r.id]?.title?.trim() || r.title), changes };
}

/** Why this browser's books couldn't go to the server first: the last sync's own error, or being offline. */
function notSavedWhy() {
  const first = 'Breader couldn’t save the books in this browser first.';
  if (status.state === 'error' && status.message) return `${first} ${status.message}`;
  return `${first} Try again when you’re online.`;
}

/** Moves to the library the session was just opened on, or opens this browser's own again. Call holding the sync lock. */
async function swapSafely(libraryId: string, key: string | null) {
  try {
    return await swapLocked(libraryId, key);
  } catch (e) {
    // When this fails too, the next sync does it (signedIn).
    await openOwn().catch(() => {});
    throw e;
  }
}

/** Replaces this browser's library with the one the session is now open on. Call holding the sync lock. */
async function swapLocked(libraryId: string, key: string | null) {
  const pull = await api.get<PullResponse>(`/v1/sync/pull?since=0&library=${libraryId}`);
  await withData(async () => {
    const next: SyncState = { ...fresh(libraryId), registered: true, rev: pull.rev, fields: FIELDS, timeline: pull.timeline };
    const carried = await carryLocked(pull, next);
    await host!.replaceLocked(pull, key, carried, { [KEY]: next });
    seen = next;
  });
  setStatus({});
  tell('sync');
  movedAway = false;
  if (seen.uploads.length) schedule();
  return pull;
}

/**
 * The books only this browser has, which move with it into the library being opened, and are queued
 * in its sync state. One that library has whole stays as it is there.
 */
async function carryLocked(pull: PullResponse, next: SyncState): Promise<Carried> {
  const { records, reads, edits } = await host!.settleLocked();
  const s = await load();
  const there = new Map(pull.books.map((b) => [b.id, b]));
  const out: Carried = { records: [], reads: {}, edits: {} };
  for (const r of records) {
    if (!onlyHere(r, s)) continue;
    const its = there.get(r.id);
    if (its && its.removedAt === null && its.fileId) continue;
    if ((await store.get(`file:${r.id}`)) === undefined) continue;
    next.uploads.push(r.id);
    if (its && its.removedAt === null) {
      // Its card moved there already (a login that took the books over): only the file goes along.
      out.records.push(fromWire(its, { ...r, fileId: undefined, coverId: undefined }));
      continue;
    }
    // Sharing it was with those who hold the other library's key.
    const moved: BookRecord = { ...r, shared: false, sharedOnly: undefined, fileId: undefined, coverId: undefined };
    out.records.push(moved);
    if (its) enqueue(next, { type: 'book.restore', bookId: r.id });
    enqueue(next, { type: 'book.put', book: toWire(moved) });
    if (reads[r.id]) {
      out.reads[r.id] = reads[r.id];
      enqueue(next, { type: 'read.put', bookId: r.id, read: readToWire(reads[r.id]) });
    }
    if (edits[r.id]) {
      out.edits[r.id] = edits[r.id];
      enqueue(next, wholeEdit(r.id, edits[r.id]));
    }
  }
  for (const m of await allCountsLocked(new Set(Object.keys(out.reads)))) enqueue(next, m);
  return out;
}

function opened(pull: PullResponse) {
  if (pull.settings) applySettings(pull.settings);
  host?.lapsed(pull.lapsed ?? []);
  setStatus({ state: 'synced', lastSynced: Date.now(), message: undefined });
  void fetchCovers(pull.books);
}

/**
 * After a login (lib/account.ts), this browser moves to the account's library (routes/account.ts).
 * Its own library is saved to the server first, so the server sees what it holds. If that is books
 * the account doesn't have, nothing changes yet: the answer is 'choose', and the caller asks the
 * reader, then calls again with claim set.
 */
export async function enterAccount(claim?: boolean): Promise<AccountResponse> {
  if (!host) throw new Error('Breader is still starting. Try again in a moment.');
  if ((await read()).libraryId) await flush();
  const out = await withSync(async () => {
    if (!(await saved())) throw new Error(notSavedWhy());
    const key = host!.snapshot().key;
    const res = await api.post<AccountResponse>('/v1/session/account', { key: key ?? undefined, claim }, 30_000);
    // This browser already holds the account's library: adopted, or the one it's on, its session
    // perhaps lost. Unless its session is all it has: a phone's home-screen app starts with the
    // login Safari had, and none of its storage.
    const held = (await read()).libraryId === res.library?.id;
    if (res.outcome === 'choose' || res.outcome === 'adopted' || held) return { res };
    return { res, pull: await swapSafely(res.library!.id, res.key ?? null) };
  });
  if (out.pull) opened(out.pull);
  else if (out.res.outcome !== 'choose') void flush();
  return out.res;
}

/** Starts syncing once the local library has loaded. */
export async function startSync(h: SyncHost) {
  host = h;
  seen = await read();
  // A library keyed before the backend existed: register it and send everything once.
  if (h.snapshot().key && !seen.libraryId) await adopt();

  window.addEventListener('online', () => void flush());
  window.addEventListener('focus', () => void flush());
  document.addEventListener('visibilitychange', () => void flush());
  window.setInterval(() => { if (document.visibilityState === 'visible') void flush(); }, 120_000);
  // Another tab changed the outbox: keep this tab's sync line current.
  onNews((news) => {
    if (news === 'sync') void read().then((s) => { seen = s; setStatus({}); }, () => {});
  });

  await flush();
  void fetchCovers(h.snapshot().records.filter((r) => r.coverId).map((r) => ({ id: r.id, coverId: r.coverId!, removedAt: null })));
}

/** Calls fn with the status each time it changes, until the returned stop is called. */
export function watchSync(fn: (s: SyncStatus) => void): () => void {
  watchers.add(fn);
  return () => { watchers.delete(fn); };
}

export function useSyncStatus() {
  const [s, setS] = useState(status);
  useEffect(() => {
    watchers.add(setS);
    setS(status);
    return () => { watchers.delete(setS); };
  }, []);
  return s;
}
