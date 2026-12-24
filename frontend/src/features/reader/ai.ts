import type { AiCastResponse, AiStatus, AiVoicesResponse, RevisitResponse } from '@breader/shared/ai';
import type { AiMusicResponse } from '@breader/shared/music';
import { flush } from '../../data/sync';
import { api } from '../../lib/api';
import { readLocal, writeLocal } from '../../lib/store';

/*
 * What an AI made of the open book, when the reader said yes to it (the book's AI switch):
 * Revisit's notes, 2 voices' marks, who's in it for character voices and the background music
 * (server/src/routes/ai.ts). The server only hands over the notes and the cast up to how far the
 * reader has read. Each answer is kept on this device too, for offline.
 */

const STATUS = 'breader.ai.status.v1';
const REVISIT = 'breader.ai.revisit.v1';
const VOICES = 'breader.ai.voices.v3';
const CAST = 'breader.ai.cast.v2';
const MUSIC = 'breader.ai.music.v1';
/** Books whose notes and marks are kept here, the most recently opened ones. */
const KEEP = 6;
const path = (bookId: string, what: string) => `/v1/books/${encodeURIComponent(bookId)}/${what}`;

// Answers kept before they said who's who across a series (v2 marks, v1 casts), or who says each
// line (v1 marks), are fetched again: kept, character voices would read everyone as hers and his.
for (const old of ['breader.ai.voices.v1', 'breader.ai.voices.v2', 'breader.ai.cast.v1']) {
  try { localStorage.removeItem(old); } catch { /* storage blocked: nothing was kept */ }
}

/** Keeps one book's answer under `key`, with the few most recent books' before it. */
function keep<T>(key: string, bookId: string, value: T | null) {
  const all = readLocal<Record<string, { at: number; v: T }>>(key, {});
  if (value === null) delete all[bookId];
  else all[bookId] = { at: Date.now(), v: value };
  const newest = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, KEEP);
  writeLocal(key, Object.fromEntries(newest));
}
const kept = <T>(key: string, bookId: string) => readLocal<Record<string, { at: number; v: T }>>(key, {})[bookId]?.v ?? null;

/** What's ready of a book, without what the AI is doing to it: that's only of this minute. */
const readyOf = ({ made, revisit, voices, music, done }: AiStatus): AiStatus => ({ made, revisit, voices, music, done });

/** Keeps what's ready of a book for offline. */
export function keepStatus(bookId: string, s: AiStatus) {
  let ready: AiStatus | null = null;
  if (s.made) ready = readyOf(s);
  keep(STATUS, bookId, ready);
}

/** Lets go of all that's kept of a book: its AI is off. */
export function forgetBook(bookId: string) {
  for (const key of [STATUS, REVISIT, VOICES, CAST, MUSIC]) keep(key, bookId, null);
}

/** What was ready of a book the last time the server said, or null. An older app kept what was being done too. */
export function keptStatus(bookId: string): AiStatus | null {
  const s = kept<AiStatus>(STATUS, bookId);
  if (!s) return null;
  return readyOf(s);
}

/** Waits for the reader's latest place to reach the server, but not for long. */
const settle = () => Promise.race([flush().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);

/** Revisit's notes, up to where the reader has read. Offline, the ones fetched last time. */
export async function loadRevisit(bookId: string): Promise<{ notes: RevisitResponse; offline: boolean }> {
  await settle();
  try {
    const notes = await api.get<RevisitResponse>(path(bookId, 'revisit'));
    keep(REVISIT, bookId, notes);
    return { notes, offline: false };
  } catch (e) {
    const notes = kept<RevisitResponse>(REVISIT, bookId);
    if (notes) return { notes, offline: true };
    throw e;
  }
}

/** Who's in the book so far, for character voices. Offline, or should the server fail, the ones fetched last time. */
export async function loadCast(bookId: string): Promise<AiCastResponse | null> {
  await settle();
  try {
    const cast = await api.get<AiCastResponse>(path(bookId, 'cast'));
    keep(CAST, bookId, cast);
    return cast;
  } catch {
    return kept<AiCastResponse>(CAST, bookId);
  }
}

/** The cast fetched last time, if any, to show while asking again. */
export const keptCast = (bookId: string) => kept<AiCastResponse>(CAST, bookId);

/** How long until a part that couldn't be fetched is asked for again. */
const AGAIN_MS = 20_000;

/**
 * Loads a part of the open book, and again every little while until it's as new as `made`: a dropped
 * connection mustn't leave the book without it. `take` gets it each time it changes, and whether it
 * came later than the first try. Gives back how to stop.
 */
export function loadTill<T extends { made: string }>(made: string, load: () => Promise<T | null>, take: (part: T | null, late: boolean) => void): () => void {
  let live = true;
  let timer = 0;
  let tries = 0;
  let had: T | null = null;
  const ask = async () => {
    const part = await load();
    if (!live) return;
    tries++;
    if (tries === 1 || part?.made !== had?.made) take(part, tries > 1);
    had = part;
    if (part && part.made >= made) return;
    timer = window.setTimeout(ask, AGAIN_MS);
  };
  void ask();
  return () => {
    live = false;
    window.clearTimeout(timer);
  };
}

/** 2 voices' marks for the book: kept here once fetched, and fetched again only when they change. */
export async function loadVoiceMarks(bookId: string, made: string): Promise<AiVoicesResponse | null> {
  const have = kept<AiVoicesResponse>(VOICES, bookId);
  if (have?.made === made) return have;
  try {
    const marks = await api.get<AiVoicesResponse>(path(bookId, 'voices'));
    keep(VOICES, bookId, marks);
    return marks;
  } catch {
    return have;
  }
}

/** The book's background music: kept here once fetched, and fetched again only when it changes. */
export async function loadMusic(bookId: string, made: string): Promise<AiMusicResponse | null> {
  const have = kept<AiMusicResponse>(MUSIC, bookId);
  if (have?.made === made) return have;
  try {
    const music = await api.get<AiMusicResponse>(path(bookId, 'music'));
    keep(MUSIC, bookId, music);
    return music;
  } catch {
    return have;
  }
}
