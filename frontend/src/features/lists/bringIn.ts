import { MOST_KEPT, MOST_MAL_IDS, type AniCard, type ListEntry, type MangaFound, type MangaLink } from '@breader/shared/manga';
import type { SyncTracker } from '@breader/shared/trackers';
import type { ReadState } from '../../books/types';
import { ApiError } from '../../lib/api';
import type { About } from '../manga/MangaPage';
import { linksTo, readOf } from './place';

/*
 * A reader's AniList, MyAnimeList or MangaBaka list into My manga: each series found where it's read (by
 * AniList's card, as Browse finds one), added with where it is on the list and how far it's read.
 * One already in My manga only takes its place on the list. A series found by its name alone is
 * added but marked to check; one no site has is left out and named at the end.
 */

/** Series looked for at once: each is a site search or two the first time. */
const AT_ONCE = 3;
/** Between two series appearing, so they rise in one after another. */
const APART_MS = 90;

/** What an import asks of the server and the library: apart, so it can be tried without them. */
export interface ImportHands {
  /** The languages picked, a comma between, the one liked best first (MangaPrefs.lang). */
  lang: string;
  malCards(ids: number[]): Promise<Record<string, AniCard>>;
  /** Where each is read, as far as the server knows already; one it doesn't is left out. */
  foundKept(ids: number[], adult: boolean): Promise<Record<string, MangaFound[]>>;
  /** Where one is read, looked for on the sites. */
  found(id: number, adult: boolean): Promise<MangaFound[]>;
  about(found: MangaFound, adult: boolean): Promise<About>;
  /** The series in My manga read from one of these copies, by its id; null when none is. */
  had(found: MangaFound[]): string | null;
  /**
   * Adds the series, read from url, as if added when the list last changed it (at); gives its id.
   * on: its ids on the lists, sent with it, so one found by name alone never syncs before a check.
   */
  add(about: About, url: string, at: number | null, on: ListIds): Promise<string>;
  /** A series in My manga only through a shared library: back in My manga. */
  bringBack(id: string): void;
  setStatus(id: string, status: ListEntry['status']): void;
  setRead(id: string, read: ReadState): void;
  /** The url a copy is read from, in the one language of those picked it was found in (series.ts readUrlOf). */
  urlOf(found: MangaFound, lang: string): string;
  wait(ms: number): Promise<void>;
  now(): number;
}

/** What an import says as it goes. */
export interface ImportSteps {
  /** How many series it will look for. */
  onTotal(total: number): void;
  /** One more looked for, added or not. */
  onDone(done: number): void;
  /** A series in My manga. unsureOf: the list's title, when it was found by name alone, not by the list's own link. */
  onAdded(id: string, unsureOf: string | null): void;
}

/** A series' ids on AniList, MyAnimeList and MangaBaka, as the list named them, and its title there. */
export interface ListIds {
  anilist: number;
  /** Known when the list is MyAnimeList's; else the server looks it up. */
  mal: number | null;
  /** Known when the list is MangaBaka's; else the server looks it up. */
  mangabaka: number | null;
  listed: string;
  /** Found by the list's own link; false: by its name alone, to check. */
  sure: boolean;
}

export interface ImportResult {
  added: number;
  /** In My manga already: only their place on the list changed. */
  had: number;
  /** Added, found by name alone: the reader checks them. */
  unsure: number;
  /** On the list, but no site has them: their titles. */
  missing: string[];
}

/** An entry with AniList's card, to find it by. */
type Carded = { entry: ListEntry; card: AniCard };

/**
 * Each MyAnimeList series' AniList card, asked a page of ids at a time; one AniList lacks stays null.
 * AniList's and MangaBaka's lists come with theirs.
 */
async function withCards(tracker: SyncTracker, entries: ListEntry[], hands: ImportHands): Promise<ListEntry[]> {
  if (tracker !== 'mal') return entries;
  const ids = entries.filter((e) => e.card === null).map((e) => e.id);
  const cards: Record<string, AniCard> = {};
  for (let i = 0; i < ids.length; i += MOST_MAL_IDS) {
    Object.assign(cards, await hands.malCards(ids.slice(i, i + MOST_MAL_IDS)));
  }
  return entries.map((e) => {
    if (e.card !== null) return e;
    return { ...e, card: cards[String(e.id)] ?? null };
  });
}

/** Where each is read as far as the server knows already, asked many at a time; 18+ series apart. */
async function keptFor(carded: Carded[], hands: ImportHands): Promise<Map<number, MangaFound[]>> {
  const kept = new Map<number, MangaFound[]>();
  for (const adult of [false, true]) {
    const ids = carded.filter((c) => c.card.adult === adult).map((c) => c.card.id);
    for (let i = 0; i < ids.length; i += MOST_KEPT) {
      const got = await hands.foundKept(ids.slice(i, i + MOST_KEPT), adult);
      for (const [id, found] of Object.entries(got)) kept.set(Number(id), found);
    }
  }
  return kept;
}

/** The links of a MangaDex copy among them, to tell it's surely the series; none when there's none. */
async function linksOf(found: MangaFound[], about: About, adult: boolean, hands: ImportHands): Promise<MangaLink[]> {
  if (about.kind === 'mangadex') return about.series.links;
  const md = found.find((f) => f.kind === 'mangadex');
  if (!md) return [];
  const other = await hands.about(md, adult);
  if (other.kind !== 'mangadex') return [];
  return other.series.links;
}

/** The laptop being off stops the whole import; any other failure loses only that series. */
const stopsAll = (e: unknown) => e instanceof ApiError && e.code === 'laptop_off';

/** When the list last changed a series, never later than now: where it sits in My manga. */
function listedAt(entry: ListEntry, now: number): number | null {
  if (entry.at !== null && entry.at < now) return entry.at;
  return null;
}

/** A list in lots, each brought in as it comes: MangaBaka's a page at a time, AniList's and MyAnimeList's whole. */
export type ListLots = AsyncIterable<ListEntry[]>;

/** A list read whole, as one lot. */
export async function* lotOf(entries: ListEntry[]): AsyncGenerator<ListEntry[]> {
  yield entries;
}

/**
 * Brings each lot in as it comes, the next read meanwhile; the total grows with each. A lot that
 * can't be read stops the import there: those brought in already stay.
 */
export async function importList(tracker: SyncTracker, lots: ListLots, hands: ImportHands, steps: ImportSteps): Promise<ImportResult> {
  const result: ImportResult = { added: 0, had: 0, unsure: 0, missing: [] };
  let total = 0;
  let done = 0;

  // Series appear one after another, at least APART_MS between two, across lots too.
  let lastAdded: number | null = null;
  const addPaced = async (about: About, url: string, listed: number | null, on: ListIds) => {
    // Its turn is taken before waiting, so series looked for at once still come apart.
    const now = hands.now();
    let at = now;
    if (lastAdded !== null) at = Math.max(now, lastAdded + APART_MS);
    lastAdded = at;
    if (at > now) await hands.wait(at - now);
    return hands.add(about, url, listed, on);
  };

  /** Those in My manga by now: one whose list place then fails is still not missing. */
  const inLibrary = new Set<Carded>();
  const bring = async (one: Carded, kept: Map<number, MangaFound[]>) => {
    const { entry, card } = one;
    const found = kept.get(card.id) ?? (await hands.found(card.id, card.adult));
    if (found.length === 0) {
      result.missing.push(entry.title);
      return;
    }
    const had = hands.had(found);
    if (had !== null) {
      hands.bringBack(had);
      inLibrary.add(one);
      result.had += 1;
      hands.setStatus(had, entry.status);
      return;
    }
    const first = found[0];
    const about = await hands.about(first, card.adult);
    const sure = linksTo(await linksOf(found, about, card.adult, hands), tracker, entry.id, card.id);
    let mal: number | null = null;
    if (tracker === 'mal') mal = entry.id;
    // A MangaBaka list names the series by its MangaBaka id: the sync needn't look it up.
    let mangabaka: number | null = null;
    if (tracker === 'mangabaka') mangabaka = entry.id;
    const on: ListIds = { anilist: card.id, mal, mangabaka, listed: entry.title, sure };
    const id = await addPaced(about, hands.urlOf(first, hands.lang), listedAt(entry, hands.now()), on);
    inLibrary.add(one);
    result.added += 1;
    let unsureOf: string | null = null;
    if (!sure) {
      result.unsure += 1;
      unsureOf = entry.title;
    }
    try {
      hands.setStatus(id, entry.status);
      const read = readOf(entry, hands.now());
      if (read) hands.setRead(id, read);
    } finally {
      steps.onAdded(id, unsureOf);
    }
  };

  /** One lot's series, AT_ONCE at a time; throws what stops the whole import. */
  const bringLot = async (entries: ListEntry[]) => {
    total += entries.length;
    steps.onTotal(total);
    const all = await withCards(tracker, entries, hands);
    const carded: Carded[] = [];
    for (const entry of all) {
      if (entry.card) {
        carded.push({ entry, card: entry.card });
      } else {
        result.missing.push(entry.title);
        done += 1;
      }
    }
    steps.onDone(done);
    const kept = await keptFor(carded, hands);
    let next = 0;
    let stop: unknown = null;
    const worker = async () => {
      while (next < carded.length && stop === null) {
        const one = carded[next];
        next += 1;
        try {
          await bring(one, kept);
        } catch (e) {
          if (stopsAll(e)) stop = e;
          else if (!inLibrary.has(one)) result.missing.push(one.entry.title);
        }
        done += 1;
        steps.onDone(done);
      }
    };
    const workers: Promise<void>[] = [];
    for (let i = 0; i < AT_ONCE; i += 1) workers.push(worker());
    await Promise.all(workers);
    if (stop !== null) throw stop;
  };

  const pages = lots[Symbol.asyncIterator]();
  let coming = pages.next();
  for (;;) {
    const lot = await coming;
    if (lot.done) break;
    // The next lot is read while this one comes in.
    coming = pages.next();
    // Its failure is met when it's awaited, at its turn; this only keeps it from counting as unhandled meanwhile.
    coming.catch(() => {});
    await bringLot(lot.value);
  }
  return result;
}
