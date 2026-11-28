import { isLang, LANGS, type Lang } from '@breader/shared/voices';
import type { BookRecord } from '../../../books/types';
import { refreshLibrary, sharedLangOf, tokenForFile } from '../../../data/shelf';
import { flush } from '../../../data/sync';
import { recordNow } from '../../../data/useLibrary';
import { readLocal, writeLocal } from '../../../lib/store';

/*
 * The language a book reads aloud in (ADR 0006). The server's model tells each uploaded book's
 * (server/src/jobs/langs.ts) and sync brings it as `lang`; until then the book waits for it. English,
 * French, German, Spanish and Portuguese read in Phonon's voices. Any other has none yet, so the
 * reader is told, and may have it read by the browser's own voice for that language, where it has
 * one (browser.ts). The bundled samples are English.
 *
 * A book whose language can't be told (`und`: no model could be reached, or it has no words), or
 * whose file isn't on the server to tell it by, asks the reader: one of Phonon's languages, or
 * Other. Their answer is kept on this device, until the server tells one.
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

/** What a book speaks, from its record, and the reader's answer where its language can't be told. */
export function speaksOf(b: Pick<BookRecord, 'source' | 'lang'>, picked?: string): Speaks {
  if (b.source === 'sample') return ENGLISH;
  // Read from a catalogue (remote), never a file of the server's to tell by.
  if (b.source === 'remote') return ENGLISH;
  if (!b.lang) return { kind: 'waiting' };
  let code = b.lang;
  if (code === UNDETERMINED) {
    if (!picked) return { kind: 'ask' };
    code = picked;
  }
  if (isLang(code)) return { kind: 'voices', lang: code };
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

/** How often a book waiting for its language asks the server again. */
export const WAIT_EVERY_MS = 3_000;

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

/**
 * What a book speaks, waiting while the server hasn't told its language yet and asking it again
 * every few seconds. A book whose file still isn't on the server once asked (a library with no
 * key, or a file that couldn't be sent) can't be told, so its reader is asked. Null once `live`
 * says to stop waiting.
 */
export async function waitToBeTold(b: Told, live: () => boolean): Promise<Speaks | null> {
  let speaks = speaksNow(b);
  while (speaks.kind === 'waiting') {
    if (!live()) return null;
    await askAgain(b);
    speaks = speaksNow(b);
    if (speaks.kind !== 'waiting') break;
    if (!fileOnServer(b)) {
      speaks = speaksOf({ ...b, lang: UNDETERMINED }, pickedLang(b.id));
      break;
    }
    if (!live()) return null;
    await pause(WAIT_EVERY_MS);
    speaks = speaksNow(b);
  }
  if (!live()) return null;
  return speaks;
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
 * The reader's answer for a book whose language can't be told: kept on this device, by the book.
 */
const PICKED = 'breader.bookLang.v1';
let picks = readLocal<Record<string, string>>(PICKED, {});

/** The reader's answer for a book, if they gave one. */
export const pickedLang = (book: string): string | undefined => picks[book];

export function setPickedLang(book: string, code: string) {
  picks = { ...picks, [book]: code };
  writeLocal(PICKED, picks);
}

/**
 * The language the reader gave for a book, while it's the one the book reads in: the server can't
 * tell one, or hasn't the file to tell it by. Null while the server is still to tell it, once it
 * tells a language, or when they gave none.
 */
export function langByHand(b: Told): string | null {
  const picked = pickedLang(b.id);
  if (!picked) return null;
  const told = langNow(b);
  if (told === UNDETERMINED) return picked;
  if (told) return null;
  // Not told yet: the pick counts only where the server can't tell it (waitToBeTold).
  if (fileOnServer(b)) return null;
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
