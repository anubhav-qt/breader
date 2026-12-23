import { langFor, LANGS, type Lang } from '@breader/shared/voices';
import type { BookRecord } from '../../../books/types';
import { refreshLibrary, sharedLangOf, tokenForFile } from '../../../data/shelf';
import { flush, serverAway } from '../../../data/sync';
import { recordNow } from '../../../data/useLibrary';
import { readLocal, writeLocal } from '../../../lib/store';

/*
 * The language a book reads aloud in (ADR 0006). The server's model tells each uploaded book's
 * (server/src/jobs/langs.ts) and sync brings it as `lang`; until then the book waits for it. Phonon's
 * 15 languages (shared LANGS) read in its voices, whichever code of theirs it comes as (langFor).
 * Any other has none yet, so the reader is told, and may have it read by the browser's own voice for
 * that language, where it has one (browser.ts). The bundled samples are English.
 *
 * A book whose language can't be told (`und`: no model answered, or it has no words), whose file
 * isn't on the server to tell it by, or that has waited long enough, asks the reader: one of
 * Phonon's languages, or Other. Their answer is kept on this device, and one the server tells later
 * never undoes it: they may change it themselves.
 */

export type Speaks =
  /** Phonon has voices for it. */
  | { kind: 'voices'; lang: Lang }
  /** Not told yet: play waits for it. */
  | { kind: 'waiting' }
  /** It can't be told: the reader is asked. */
  | { kind: 'ask' }
  /** Another language, by its ISO 639 code, or `mis` for the reader's Other. */
  | { kind: 'other'; code: string };

/** Kept from the server for a book whose language can't be told (ISO 639's undetermined). */
export const UNDETERMINED = 'und';
/** The reader's Other: a language Breader has no voices for (ISO 639-2's uncoded languages). */
export const OTHER = 'mis';

export const ENGLISH: Speaks = { kind: 'voices', lang: 'en' };

/**
 * The language to go by: the reader's own answer before the server's. Only Other gives way, to a
 * language that has no voices here either: the server says which one it is.
 */
function codeOf(told: string | undefined, picked: string | undefined): string | undefined {
  if (!picked) return told;
  const named = !!told && told !== UNDETERMINED && !langFor(told);
  if (picked === OTHER && named) return told;
  return picked;
}

/** What a book speaks, from its record and the reader's answer, if they gave one. */
export function speaksOf(b: Pick<BookRecord, 'source' | 'lang'>, picked?: string): Speaks {
  if (b.source === 'sample') return ENGLISH;
  // Read from a catalogue (remote), never a file of the server's to tell by.
  if (b.source === 'remote') return ENGLISH;
  const code = codeOf(b.lang, picked);
  if (!code) return { kind: 'waiting' };
  if (code === UNDETERMINED) return { kind: 'ask' };
  const lang = langFor(code);
  if (lang) return { kind: 'voices', lang };
  return { kind: 'other', code };
}

type Told = Pick<BookRecord, 'id' | 'source' | 'lang' | 'fileId'>;

/** What a book speaks as the app has it now, with the reader's answer. */
export function speaksNow(b: Told): Speaks {
  return speaksOf({ ...b, lang: langNow(b) }, pickedLang(b.id));
}

/** The book's language as the app has it now: its own library's record, else a shared library's copy of its file. */
export function langNow(b: Told): string | undefined {
  if (b.lang) return b.lang;
  const own = recordNow(b.id)?.lang;
  if (own) return own;
  if (b.fileId) return sharedLangOf(b.fileId);
  return undefined;
}

/**
 * The language a book's words are marked as, for the browser: what's known of it here, else what its
 * file says (`said`), which also tells its country ("pt-BR"). Undefined when neither does.
 */
export function textLang(b: Told, said?: string): string | undefined {
  let code = codeOf(langNow(b), pickedLang(b.id));
  if (b.source === 'sample') code = 'en';
  if (!code || code === UNDETERMINED || code === OTHER) return said;
  if (said?.split('-')[0].toLowerCase() === code) return said;
  return code;
}

/** How often a book waiting for its language asks the server again. */
export const WAIT_EVERY_MS = 3_000;
/** The longest it waits before the reader is asked, while the server answers: telling one takes it a few seconds. */
export const WAIT_AT_MOST_MS = 20_000;
/** The same once the server isn't answering: it can't tell one. */
export const WAIT_AWAY_MS = 5_000;

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Whether the server has the book's file, to tell its language by. */
function fileOnServer(b: Told): boolean {
  if (b.fileId) return true;
  return !!recordNow(b.id)?.fileId;
}

/** Asks the server again for what it has: the reader's own library, and the shared one the book is from. */
async function askAgain(b: Told) {
  await flush().catch(() => {});
  if (b.source !== 'shelf' || !b.fileId) return;
  const token = tokenForFile(b.fileId);
  if (token) await refreshLibrary(token, true).catch(() => {});
}

/** How long a book may wait for its language, as the server is now. */
function waitAtMost(): number {
  if (serverAway()) return WAIT_AWAY_MS;
  return WAIT_AT_MOST_MS;
}

/**
 * What a book speaks, waiting while the server hasn't told its language yet and asking it again
 * every few seconds. Its reader is asked once it has waited long enough, or at once when its file
 * still isn't on the server (a library with no key, or a file that couldn't be sent). Null once
 * `live` says to stop waiting.
 */
export async function waitToBeTold(b: Told, live: () => boolean): Promise<Speaks | null> {
  const since = Date.now();
  const waited = () => Date.now() - since;
  while (live()) {
    const now = speaksNow(b);
    if (now.kind !== 'waiting') return now;
    // The server may take long to answer, or never: the wait ends all the same.
    await Promise.race([askAgain(b), pause(WAIT_AT_MOST_MS - waited())]);
    const told = speaksNow(b);
    if (!live()) return null;
    if (told.kind !== 'waiting') return told;
    if (!fileOnServer(b) || waited() >= waitAtMost()) return { kind: 'ask' };
    await pause(Math.min(WAIT_EVERY_MS, waitAtMost() - waited()));
  }
  return null;
}

/** A language's name in English, as the browser knows it ("Japanese"), or null for `und`, Other or one it doesn't know. */
export function langName(code: string): string | null {
  if (code === UNDETERMINED || code === OTHER) return null;
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
    if (!name || name === code) return null;
    return name;
  } catch {
    return null;
  }
}

/*
 * Books the reader chose to hear in the browser's own voice: kept on this device, so the choice
 * isn't asked again each time.
 */
const BROWSER = 'breader.browserVoice.v1';
let browserBooks = new Set(readLocal<string[]>(BROWSER, []));

export const readsInBrowser = (book: string) => browserBooks.has(book);

export function setReadsInBrowser(book: string, on: boolean) {
  const next = new Set(browserBooks);
  if (on) next.add(book);
  else next.delete(book);
  browserBooks = next;
  writeLocal(BROWSER, [...next]);
}

/*
 * The reader's answer for a book whose language couldn't be told: kept on this device, by the book.
 */
const PICKED = 'breader.bookLang.v2';
/** From when there were five languages to pick from. */
const OF_FIVE = 'breader.bookLang.v1';

/** Answers from when there were five. An Other then may have voices now, so that book is told or asked again. */
function picksOfFive(): Record<string, string> {
  const kept = Object.entries(readLocal<Record<string, string>>(OF_FIVE, {}));
  return Object.fromEntries(kept.filter(([, code]) => code !== OTHER));
}

let picks = readLocal<Record<string, string> | null>(PICKED, null) ?? picksOfFive();

/** The reader's answer for a book, if they gave one. */
export const pickedLang = (book: string): string | undefined => picks[book];

export function setPickedLang(book: string, code: string) {
  picks = { ...picks, [book]: code };
  writeLocal(PICKED, picks);
}

/** The language the reader gave for a book, where that's the one it reads in. Null when they gave none. */
export function langByHand(b: Told): string | null {
  const picked = pickedLang(b.id);
  if (!picked || codeOf(langNow(b), picked) !== picked) return null;
  return picked;
}

/** Whether two answers read the same: the same language's voices, or the same other language. */
export function sameSpeaks(a: Speaks, b: Speaks): boolean {
  if (a.kind === 'voices' && b.kind === 'voices') return a.lang === b.lang;
  if (a.kind === 'other' && b.kind === 'other') return a.code === b.code;
  return a.kind === b.kind;
}

/** A pick's name as the reader picked it: a language, or Other. */
export function choiceName(code: string): string {
  const choice = LANG_CHOICES.find((c) => c.code === code);
  if (choice) return choice.name;
  return langName(code) ?? code;
}

/** What the reader is asked to pick from: Phonon's languages by name, then Other. */
export const LANG_CHOICES: Array<{ code: string; name: string }> = [
  ...LANGS.map((l) => ({ code: l, name: langName(l) ?? l })),
  { code: OTHER, name: 'Other' },
];
