import { langsIn, mangaLang, type MangaFound } from '@breader/shared/manga';
import { remoteOf } from '../../books/remote';

/*
 * A series' page keeps to one language (MangaPage.tsx), however many the reader picked: its other
 * copies are looked for, read and filled in from in that one alone, so a series read in English
 * never goes on in Korean. Which one: the language it's read in where it was opened.
 */

/** A place, and the language it's read in there. */
export interface ReadPlace {
  at: MangaFound;
  lang: string;
}

/** The language a page opens in. sure: nothing still coming can change it. wait: nothing is looked for until it's sure. */
export interface Opening extends ReadPlace {
  sure: boolean;
  wait: boolean;
}

/** What the series' own site says of its languages, once it answers: a site's series its one, MangaDex's all it's in. */
export interface Told {
  coming: boolean;
  readIn?: string;
  langs?: string[];
}

/** The language liked best of those picked (MangaPrefs.lang), or English when any will do. */
export function firstLang(picked: string): string {
  return langsIn(picked)[0] ?? 'en';
}

/** The language a found series is read in, or null when its place didn't say. */
export function langOf(f: MangaFound): string | null {
  if (!f.card.readIn) return null;
  return mangaLang(f.card.readIn);
}

/** The same series, said to be read in lang. */
export function readInLang(f: MangaFound, lang: string): MangaFound {
  if (f.kind === 'mangadex') return { ...f, card: { ...f.card, readIn: lang } };
  return { ...f, card: { ...f.card, readIn: lang } };
}

/** Those read in lang, or that don't say, which were asked for in it. */
export function onlyIn(found: MangaFound[], lang: string): MangaFound[] {
  const out: MangaFound[] = [];
  for (const f of found) {
    const own = langOf(f);
    if (own === null || own === lang) out.push(readInLang(f, lang));
  }
  return out;
}

/**
 * A series' copies by the languages picked, the one liked best first; those in no picked language, or
 * that don't say one, last. Within a language, as they came.
 */
export function byPicked(found: MangaFound[], picked: string): MangaFound[] {
  const langs = langsIn(picked);
  const out: MangaFound[] = [];
  for (const lang of langs) {
    out.push(...found.filter((f) => langOf(f) === lang));
  }
  const rest = found.filter((f) => !out.includes(f));
  return [...out, ...rest];
}

/** Where a series in My manga is read, among the places it was found, and in what language; null when that isn't known. */
export function libraryPlace(found: MangaFound[], recordOf: (id: string) => { url?: string } | undefined): ReadPlace | null {
  for (const at of found) {
    const rec = recordOf(at.card.id);
    if (!rec) continue;
    const w = remoteOf(rec.url);
    if (w && w.kind === 'mangadex') return { at, lang: w.lang };
    const lang = langOf(at);
    if (lang !== null) return { at, lang };
  }
  return null;
}

/** The language to read a MangaDex series in, of those it's in: the first picked it has, else English, else any. */
function dexLang(langs: string[], picked: string): string {
  if (langs.length === 0) return firstLang(picked);
  for (const lang of langsIn(picked)) {
    if (langs.includes(lang)) return lang;
  }
  if (langs.includes('en')) return 'en';
  return langs[0];
}

/**
 * The language a series' page opens in: the one it's read in in My manga (library), else its first
 * place's. One that doesn't say is taken as in the first picked until its site answers (told); with
 * one language picked that's nearly always right, so nothing waits, and it's put right if it wasn't.
 */
export function openingOf(found: MangaFound[], library: ReadPlace | null, picked: string, told: Told): Opening {
  if (library) return { ...library, sure: true, wait: false };
  const at = found[0];
  const own = langOf(at);
  let langs: string[] = [];
  let lang = firstLang(picked);
  let known = false;
  if (at.kind === 'mangadex') {
    langs = at.card.langs;
    if (langs.length === 0 && told.langs) langs = told.langs;
    lang = dexLang(langs, picked);
    known = langs.length > 0;
  } else if (told.readIn) {
    lang = mangaLang(told.readIn);
    known = true;
  }
  if (own !== null && (langs.length === 0 || langs.includes(own))) {
    lang = own;
    known = true;
  }
  const sure = known || !told.coming;
  const wait = !sure && langsIn(picked).length !== 1;
  return { at, lang, sure, wait };
}

/** The places a page starts from: the one it's read at, then the others it was found in, in that language. */
export function placesIn(found: MangaFound[], read: ReadPlace): MangaFound[] {
  const others = found.filter((f) => f.card.id !== read.at.card.id);
  return [readInLang(read.at, read.lang), ...onlyIn(others, read.lang)];
}

/** The copies a series in My manga was filled in from (its url), for its page in lang: none when it's read in another. */
export function fillersIn(url: string | undefined, lang: string): string[] {
  const own = remoteOf(url);
  if (!url || !own) return [];
  if (own.kind === 'mangadex' && own.lang !== lang) return [];
  const [, ...rest] = url.split('|');
  return rest.filter((part) => {
    const w = remoteOf(part);
    return !w || w.kind === 'source' || w.lang === lang;
  });
}
