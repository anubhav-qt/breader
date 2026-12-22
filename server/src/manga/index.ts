import { ANILIST_SORTS, isGone, KNOWN_KINDS, langsIn, MANGADEX_SOURCE, knownKind, namesOf, withCopiesKind, withGuess, withKind, type AniCard, type AniListSort, type MangaChapter, type MangaChapters, type MangaCopies, type MangaCopy, type MangaFound, type MangaKind, type MangaSearchResult, type MangaSeries, type MangaSort, type Placed, type SavedPlaces, type SourceSeries } from '@breader/shared';
import { both, freshly, Memo, MemoryStore, near, type Store } from '../lib/cache.ts';
import { modelsOff, withoutModels } from '../lib/unasked.ts';
import { ApiError } from '../lib/errors.ts';
import { coreOnly, gateOf, type ReaderSources, type SourceGate } from '../extensions/sources.ts';
import { log } from '../log.ts';
import { copiesOf, measure } from './copies.ts';
import { Covers, type Cover, type CoverWidth } from './covers.ts';
import type { Archive } from '../lib/archive.ts';
import { makeDown, type Down } from './down.ts';
import { Disk, pictureType, type DiskOptions, type Picture, type Pooled } from './disk.ts';
import { DEADLINE, find, GRACE, wantedKind, type Place, type Wanted } from './find.ts';
import { copiesOfCard, isCardsSeries } from './anifound.ts';
import { makeAniList, type AniList, type AniListAsk } from './anilist.ts';
import { makeMal, type Mal } from './mal.ts';
import { makeLooks, type Looks } from './looks.ts';
import { makeMangaDex } from './mangadex.ts';
import type { Curate, Tab } from './curate.ts';
import type { NamesAsk } from './names.ts';
import type { Same } from './same.ts';
import type { SavedShelf } from './shelf.ts';
import { makeSuwayomi, type Suwayomi } from './suwayomi.ts';

/*
 * Manga through the laptop: one search across MangaDex and the sources of Breader's Suwayomi server
 * (find.ts), and each series, its chapters and their pages from wherever it is. Suwayomi is on when
 * the server is given its address. Browsing (a list, not a search by name) shows its sources only,
 * and MangaDex only when there's none to browse: none in the language asked, or Suwayomi off or
 * down. Top rated is the exception, MangaDex's alone, as no source lists by rating.
 */

/** The reader's sources, as a search sends them (extensions/sources.ts). */
export interface PlacePicks {
  ext?: string[];
  off?: string[];
}

export interface Manga {
  /** onSome: what's found so far, each time a place brings something, before the lot's whole. */
  /**
   * ext: the reader's own sources (extensions/sources.ts); without, the core alone. off: Breader's
   * Default Sources they turned off, MangaDex among them; asked all the same when nothing else is.
   */
  search(q: { q?: string; lang?: string; sort?: MangaSort; adult?: boolean; adultOnly?: boolean; doujinshi?: boolean; kinds?: MangaKind[]; names?: string[]; next?: string; ext?: string[]; off?: string[] }, onSome?: (items: MangaFound[]) => void): Promise<MangaSearchResult>;
  /** A MangaDex series, its chapters in a language, a chapter's page (from 0) and a cover. */
  series(id: string, adult: boolean): Promise<MangaSeries>;
  chapters(id: string, lang: string): Promise<MangaChapters>;
  /** quiet: kept on disk without counting as read (disk.ts), for the keeper. */
  page(chapterId: string, n: number, saver: boolean, quiet?: boolean): Promise<Picture>;
  /** early: fetched again that much before it's due, and waited for (covers.ts). */
  cover(mangaId: string, file: string, size: '256' | '512', early?: number): Promise<Cover>;
  /** A series on one of Suwayomi's sources (SourceId: sw:<source>:<address>), and the like. */
  sourceSeries(id: string, adult: boolean): Promise<SourceSeries>;
  sourceChapters(id: string): Promise<MangaChapters>;
  sourceCover(id: string, size: '256' | '512', early?: number): Promise<Cover>;
  /** The prefetch says how long a series' covers are kept, by the list it's in (covers.ts). */
  coversFor(id: string, freshFor: number): Promise<void>;
  /** How many pages a chapter of a source has. */
  sourcePages(chapterId: string): Promise<number>;
  sourcePage(chapterId: string, n: number, quiet?: boolean): Promise<Picture>;
  /** Copies whose pages stopped coming, tried again each hour (down.ts). */
  down: Down;
  /** How many full size pages any chapter has, MangaDex's or a source's. */
  chapterPages(chapterId: string): Promise<number>;
  /** Any chapter's full size page, MangaDex's or a source's; quiet: not counted as read (disk.ts). */
  chapterPage(chapterId: string, n: number, quiet?: boolean): Promise<Picture>;
  /** A series' copies in its place (copies.ts), their pages measured: MangaDex's in a language, a source's (sw:…) in its own. */
  copies(id: string, lang: string): Promise<MangaCopies>;
  /** Everywhere a series was found and each place's copies, as a sheet saw them (prefetch.ts), kept by every place's id. */
  keepPlaces(saved: SavedPlaces): void;
  /**
   * Those kept for a place's id, or null when no sheet has kept any. picks: the reader's sources, as
   * a search sends them (ext, off), so only places a search of theirs would ask are given.
   */
  placesOf(id: string, picks?: PlacePicks): Promise<SavedPlaces | null>;
  /** AniList: Browse's lists, and what a series' page says is related to it and like it (anilist.ts). */
  anilist: AniList;
  /** Where a series AniList knows (by its id) can be read: its copies found on the sites, none when no site has it (anifound.ts). */
  aniFound(alId: number, lang: string | undefined, adult: boolean): Promise<MangaFound[]>;
  /** The same for many at once, as far as it's kept already, asking no site: one not kept is left out, to be asked alone. */
  aniFoundKept(alIds: number[], lang: string | undefined, adult: boolean): Promise<Record<string, MangaFound[]>>;
  /** MyAnimeList, for reading a reader's list: on where the server has Breader's client id (MAL_CLIENT_ID). */
  mal: Mal | null;
  /** Ahead of readers: shelves each English source's Popular and Updated lists, or checks MangaDex's first lots without Suwayomi, then finds where the first 20 pages of each AniList list are read in English (5 of each kind alone), with their covers. */
  warm(): Promise<void>;
}

export interface MangaOptions {
  /** Where pages and covers are kept, up to so many bytes. */
  dir: string;
  cacheBytes: number;
  fetch?: typeof fetch;
  /** Calls a window: MangaDex's API overall (each source and AniList the same), and its page servers' addresses. Tests go faster. */
  pace?: { api: [number, number]; home: [number, number] };
  /** Where answers are kept: Redis, when the server has one, or R2 behind memory on the fallback (lib/answers.ts). Without, in memory. */
  store?: Store | null;
  /** Breader's Suwayomi server, when it has one. */
  suwayomi?: string;
  /** Breader's MyAnimeList client id, which reads a reader's public list. */
  malClientId?: string;
  /** How long a lot it hasn't seen may take a source for it to be browsed (suwayomi.ts). Tests go faster. */
  browseWithin?: number;
  /** Which series found are one, as the model told (same.ts). */
  same?: Same | null;
  /** Which cards don't belong in Browse's tabs, as the model told (curate.ts). */
  curate?: Curate | null;
  /**
   * Which of Suwayomi's extensions are readers' own (extensions/sources.ts): asked only for a reader
   * who added them. Without, every source is everyone's.
   */
  readerSources?: (() => Promise<ReaderSources>) | null;
  /** The kinds the walk's shelf knows for site series that never name theirs (shelf.ts), where there's a shelf. */
  saved?: (Pick<SavedShelf, 'kinds'> & Partial<Pick<SavedShelf, 'names'>>) | null;
  /** Where every page and cover is kept for good, behind the cache (lib/archive.ts). */
  archive?: Archive | null;
  /**
   * Whether a series of no known kind a search finds has its pages looked at behind it, for a
   * surer guess at its kind (looks.ts): the ThinkPad, never the fallback.
   */
  lookAtPages?: boolean;
  /** A server short of memory (the fallback): only Browse's first screens of AniList's lists are warmed. */
  light?: boolean;
  /**
   * A chapter's page from the storage pool (manga/pool.ts), asked before the site; null when the
   * pool hasn't it. Full size pages only.
   */
  pooled?: Pooled | null;
  /** Shared direct-disk mode when multiple API copies share one folder (ADR 0008). */
  disk?: DiskOptions;
  /** Where every API copy keeps the copies down (Redis); null: this process alone (down.ts). */
  downStore?: Store | null;
  /** How often Suwayomi is asked whether it's back, once it's away (suwayomi.ts). Tests go faster. */
  askBackEvery?: number;
}

const off = () => new ApiError(404, 'manga_not_found', 'That source isn’t on, on this server.');
const unmeasured = () => new ApiError(503, 'manga_unreachable', 'Its pages couldn’t be measured just now. Try again in a minute.');

/** How long a lot may wait for the model to group its series the first time they come together, within the app's 20 s for a search. */
const GROUP_WAIT = 6_000;
const SEARCH_WITHIN = 19_000;

/** How long a series' copies are fresh: groups come and go slowly, and a page's size never changes. */
const COPIES_FOR = 24 * 3_600_000;
/** And kept on after, given at once while they're measured again (lib/cache.ts). */
const COPIES_KEPT = 3 * COPIES_FOR;
/** A series' places as a sheet saw them: the walk sees most series again within a month. */
const PLACES_KEPT = 60 * 24 * 3_600_000;
/** How long where an AniList series is read is fresh: sites add series now and then; given at once for a month after, while it's looked for again. */
const ANI_FOUND_FOR = 3 * 24 * 3_600_000;
const ANI_FOUND_KEPT = 30 * 24 * 3_600_000;
/**
 * How long "no site has it" is trusted: a site can answer nothing without failing (its sites not
 * listed yet, a page it couldn't read), and a series a reader looks for shouldn't stay unread for days.
 */
const ANI_NONE_FOR = 6 * 3_600_000;
/** Pages of each AniList list warmed ahead of readers (30 series a page), with every kind on and with each kind alone, and series looked for at once. */
const ANI_WARM_PAGES = 20;
const ANI_WARM_KIND_PAGES = 5;
const ANI_WARM_AT_ONCE = 3;
/** A regroup the model missed (it's down) isn't tried again for that long: its backoff's longest (ai/tools/cooling.ts). */
const REGROUP_AGAIN = 15 * 60_000;
/** On a light server: what Browse opens on and the page after, and each kind's first. */
const ANI_WARM_LIGHT_PAGES = 2;
const ANI_WARM_LIGHT_KIND_PAGES = 1;

/** Each language asked on its own, the one liked best first; any language is one ask with none. */
function eachOf(lang: string | undefined): Array<string | undefined> {
  const langs = langsIn(lang);
  if (langs.length === 0) return [undefined];
  return langs;
}

/**
 * Copies as kept, put right for today: none on a source taken away since, and each site's with the
 * language it was looked for in, which ones kept before it was sent don't say.
 */
function keptRight(found: MangaFound[], lang: string | undefined): MangaFound[] {
  const out: MangaFound[] = [];
  for (const f of found) {
    if (isGone(f.card.id)) continue;
    if (f.kind === 'source' && !f.card.readIn && lang) out.push({ ...f, card: { ...f.card, readIn: lang } });
    else out.push(f);
  }
  return out;
}

/** Kept as found nowhere long enough ago to look again; one kept with no time, too. */
function oldNone(kept: { value: MangaFound[]; at: number | null } | undefined): boolean {
  if (kept === undefined) return false;
  if (kept.value.length > 0) return false;
  if (kept.at === null) return true;
  return Date.now() - kept.at > ANI_NONE_FOR;
}

/** The most close names a search that finds nothing gives. */
const MOST_CLOSEST = 3;

export function makeManga(opts: MangaOptions): Manga {
  const disk = new Disk(opts.dir, opts.cacheBytes, pictureType, opts.archive?.pages ?? null, opts.disk);
  const store = opts.store ?? null;
  const covers = new Covers(disk, near(store, 20_000));
  const pace = opts.pace?.api;
  const dex = makeMangaDex({ disk, covers, fetch: opts.fetch, pace: opts.pace, store, pooled: opts.pooled });
  const anilist = makeAniList({ covers, fetch: opts.fetch, store, pace });
  let mal: Mal | null = null;
  if (opts.malClientId) mal = makeMal({ clientId: opts.malClientId, fetch: opts.fetch, pace });
  let suwayomi: Suwayomi | null = null;
  const down = makeDown(opts.downStore ?? null);
  if (opts.suwayomi) suwayomi = makeSuwayomi({ url: opts.suwayomi, disk, covers, fetch: opts.fetch, pace, store, browseWithin: opts.browseWithin, pooled: opts.pooled, down, askBackEvery: opts.askBackEvery });

  /** Suwayomi, when this server has one. */
  function onSuwayomi(): Suwayomi {
    if (!suwayomi) throw off();
    return suwayomi;
  }

  let looks: Looks | null = null;
  if (suwayomi && opts.lookAtPages) looks = makeLooks({ pages: suwayomi, store: near(store, 5_000) });

  const copyStore = near(store, 500);
  const copyMemo = new Memo<MangaCopies>(copyStore, 'manga:v1:copies', COPIES_FOR, COPIES_KEPT);
  // Asked only by peeking, so its time only says how long it's kept; a sheet keeps it again each time.
  const placesMemo = new Memo<SavedPlaces>(copyStore, 'manga:v1:places', PLACES_KEPT);
  const aniFoundMemo = new Memo<MangaFound[]>(both(new MemoryStore(20_000), copyStore), 'manga:v1:al-found', ANI_FOUND_FOR, ANI_FOUND_KEPT);

  /** A series' chapters, and how to count and fetch a chapter's pages, wherever it is. */
  async function readFrom(id: string, lang: string) {
    let chapters: MangaChapter[];
    let count: (c: MangaChapter) => Promise<number>;
    let page: (c: MangaChapter, n: number) => Promise<Picture>;
    if (id.startsWith('sw:')) {
      const suwayomi = onSuwayomi();
      chapters = (await suwayomi.chapters(id)).chapters;
      count = (c) => suwayomi.pages(c.id);
      page = (c, i) => suwayomi.page(c.id, i);
    } else {
      chapters = (await dex.chapters(id, lang)).chapters;
      count = async (c) => c.pages;
      page = (c, i) => dex.page(c.id, i, false);
    }
    return { chapters, count, page };
  }

  /** Each copy measured. When not one could be, the site is likely down: that's the answer, and it isn't kept. */
  async function measureCopies(id: string, lang: string): Promise<MangaCopies> {
    const { chapters, count, page } = await readFrom(id, lang);
    const { total, plans } = copiesOf(chapters);
    const copies: MangaCopy[] = [];
    let tried = 0;
    let measured = 0;
    for (const plan of plans) {
      const copy: MangaCopy = { group: plan.group, chapters: plan.chapters, width: null, height: null };
      const sample = plan.sample;
      if (sample) {
        tried += 1;
        let pages = 0;
        try {
          pages = await count(sample);
        } catch {
          // Measured as no pages.
        }
        const size = await measure(pages, (n) => page(sample, n));
        if (size) {
          measured += 1;
          copy.width = size.width;
          copy.height = size.height;
        }
      }
      copies.push(copy);
    }
    if (tried > 0 && measured === 0) throw unmeasured();
    return { chapters: total, copies };
  }

  /** The pages Browse's AniList lists are warmed to, as readers see them: a page of every list before the next page of any. */
  function aniWarmAsks(): AniListAsk[] {
    const asks: AniListAsk[] = [];
    const ask = (sort: AniListSort, page: number, kinds: MangaKind[]) => asks.push({ sort, page, adult: false, adultOnly: false, kinds });
    const pages = opts.light ? ANI_WARM_LIGHT_PAGES : ANI_WARM_PAGES;
    const kindPages = opts.light ? ANI_WARM_LIGHT_KIND_PAGES : ANI_WARM_KIND_PAGES;
    for (let page = 1; page <= pages; page++) {
      for (const sort of ANILIST_SORTS) ask(sort, page, [...KNOWN_KINDS]);
      if (page > kindPages) continue;
      for (const kind of KNOWN_KINDS) {
        for (const sort of ANILIST_SORTS) ask(sort, page, [kind]);
      }
    }
    return asks;
  }

  /** Where an AniList series is read is kept by this key. wide: 18+ copies count. */
  const aniFoundKey = (alId: number, lang: string | undefined, wide: boolean) => `${alId}:${lang ?? 'any'}:${wide ? 1 : 0}`;

  /** Warms a series' AniList cover onto the disk, when it isn't there. */
  async function warmAniCover(alId: number) {
    if (await covers.has(`al:${alId}`)) return;
    await anilist.cover(alId, 256).catch(() => {});
  }

  /**
   * Where the series on Browse's AniList lists are read in English, looked for ahead of readers,
   * and the covers of those that are read somewhere: the first 20 pages of each list, and 5 of each
   * kind on its own, a few series at a time. A run still going isn't started again. Everything's
   * fresh for days, so after the first time a run asks only what's past its time, and waits for
   * each (freshly), keeping to the sites' pace. No model is asked: grouping waits for a reader
   * (lib/unasked.ts).
   */
  let aniWarming: Promise<void> | null = null;
  function warmAniList(): Promise<void> {
    if (aniWarming) return aniWarming;
    aniWarming = withoutModels(() => freshly(async () => {
      const seen = new Set<number>();
      for (const ask of aniWarmAsks()) {
        let cards;
        try {
          cards = (await anilist.list(ask)).items.filter((c) => !c.adult && !seen.has(c.id));
        } catch (err) {
          log.warn({ err, sort: ask.sort, page: ask.page }, 'AniList’s list couldn’t be fetched to warm');
          continue;
        }
        for (const c of cards) seen.add(c.id);
        let i = 0;
        const worker = async () => {
          while (i < cards.length) {
            const c = cards[i++];
            const found = await self.aniFound(c.id, 'en', false).catch(() => []);
            if (found.length > 0) await warmAniCover(c.id);
          }
        };
        await Promise.all(Array.from({ length: ANI_WARM_AT_ONCE }, worker));
      }
    })).finally(() => {
      aniWarming = null;
    });
    return aniWarming;
  }

  /**
   * AniList lists' copies kept without the model's word (the walk, the warm-up), looked for again
   * with it behind the reader who saw them, ANI_WARM_AT_ONCE at a time, each once.
   */
  const regroupWaiting: { key: string; look: () => Promise<MangaFound[]> }[] = [];
  const regroupKeys = new Set<string>();
  /** When a regroup last ended without the model's word, by key. */
  const regroupMissed = new Map<string, number>();
  let regrouping = 0;
  function regroupBehind(key: string, look: () => Promise<MangaFound[]>) {
    if (regroupKeys.has(key)) return;
    const missed = regroupMissed.get(key);
    if (missed !== undefined && Date.now() - missed < REGROUP_AGAIN) return;
    regroupMissed.delete(key);
    regroupKeys.add(key);
    regroupWaiting.push({ key, look });
    regroupNext();
  }
  function regroupNext() {
    if (regrouping >= ANI_WARM_AT_ONCE) return;
    const next = regroupWaiting.shift();
    if (!next) return;
    regrouping++;
    const again = async () => {
      await aniFoundMemo.get(next.key, next.look, true);
      const kept = await aniFoundMemo.kept(next.key);
      if (kept?.unasked) regroupMissed.set(next.key, Date.now());
    };
    again()
      .catch((err) => {
        regroupMissed.set(next.key, Date.now());
        log.warn({ err }, 'An AniList series’ copies couldn’t be looked for again');
      })
      .finally(() => {
        regrouping--;
        regroupKeys.delete(next.key);
        regroupNext();
      });
  }

  /**
   * Which extensions a search may ask: the core the reader has on and their own; every one without
   * readerSources.
   */
  async function gateFor(ext: string[] | undefined, off: string[] | undefined): Promise<SourceGate | undefined> {
    if (!opts.readerSources) return undefined;
    return gateOf(await opts.readerSources(), ext, off);
  }

  /** Whether a search with these picks would ask where a place is: MangaDex unless it's off, a site through the gate. */
  async function mayAskPlace(found: MangaFound, gate: SourceGate | undefined, off: string[] | undefined): Promise<boolean> {
    if (found.kind === 'mangadex') return !off?.includes(MANGADEX_SOURCE);
    if (!gate) return true;
    if (!suwayomi) return false;
    return suwayomi.mayAskFor(found.card.id, gate);
  }

  /** Shelves the core's lists ahead of readers: never a reader's own source. */
  async function warmSources(sw: Suwayomi) {
    let gate: SourceGate | undefined;
    if (opts.readerSources) {
      try {
        gate = coreOnly(await opts.readerSources());
      } catch (err) {
        log.warn({ err }, 'readers’ sources couldn’t be read, so the sources’ lists aren’t shelved now');
        return;
      }
    }
    await sw.warm(gate);
  }

  /**
   * Each site series of no known kind given the kind its series is known by: another copy's in the
   * lot, the walk's shelf's, or AniList's lists'. One still of none takes the guess its pages gave,
   * when they've been looked at, and is put in line to be looked at when they haven't (looks.ts).
   */
  async function known(items: MangaFound[]): Promise<MangaFound[]> {
    let out = withCopiesKind(items);
    let saved = new Map<string, MangaKind>();
    if (opts.saved) {
      try {
        saved = await opts.saved.kinds(out);
      } catch (err) {
        log.warn({ err }, 'the walk’s shelf couldn’t say the kinds of series found, so they go by the lot alone');
      }
    }
    out = out.map((f) => {
      if (f.kind !== 'source') return f;
      if (knownKind(f.card.kind) !== null) return f;
      let kind = saved.get(f.card.id) ?? null;
      if (kind === null) kind = anilist.kindNamed(f.card.title);
      if (kind === null) return f;
      return withKind(f, kind);
    });
    // A copy given its kind by name gives it to the rest of its series.
    out = withCopiesKind(out);
    if (!looks) return out;
    // A comic is known to be one: only one of no kind at all is guessed at.
    const unknown: string[] = [];
    for (const f of out) {
      if (f.kind === 'source' && f.card.kind === null) unknown.push(f.card.id);
    }
    if (unknown.length === 0) return out;
    const looked = await looks.kept(unknown);
    looks.queue(unknown.filter((id) => !looked.has(id)));
    return out.map((f) => {
      if (f.kind !== 'source') return f;
      const guess = looked.get(f.card.id);
      if (guess === undefined) return f;
      return withGuess(f, guess);
    });
  }

  /** The names closest to one nothing goes by: of the series the walk saved, then of AniList's lists seen. */
  async function closestTo(ask: NamesAsk, lang?: string): Promise<string[]> {
    const titles: string[] = [];
    if (opts.saved?.names) {
      try {
        titles.push(...(await opts.saved.names(ask, lang)).map((n) => n.title));
      } catch (err) {
        log.warn({ err }, 'the closest saved names were not found');
      }
    }
    titles.push(...anilist.names(ask).map((card) => card.title));
    const seen = new Set<string>();
    const out: string[] = [];
    for (const title of titles) {
      const key = title.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(title);
      if (out.length === MOST_CLOSEST) break;
    }
    return out;
  }

  /** A search's series with their kinds as known (known()), then those of a kind not asked for left out. */
  async function kinded(items: MangaFound[], w: Wanted): Promise<MangaFound[]> {
    const out = await known(items);
    return out.filter((f) => wantedKind(f.card.kind, w));
  }

  /** Where an AniList series is read in one language (any, left out), looked for once a day at most. */
  async function aniFoundIn(card: AniCard, lang: string | undefined, wide: boolean): Promise<MangaFound[]> {
    const key = aniFoundKey(card.id, lang, wide);
    const look = () => copiesOfCard(card, (q) => self.search(q), lang, wide);
    // An old "nowhere" is looked for again, and waited for.
    const again = oldNone(await aniFoundMemo.kept(key));
    const found = await aniFoundMemo.get(key, look, again);
    const right = found.filter((f) => isCardsSeries(card, f));
    // Kept before matching was this strict, with another series in it: looked for again now,
    // the rest of what's kept staying as it is.
    if (right.length < found.length) return keptRight(await aniFoundMemo.get(key, look, true), lang);
    return keptRight(right, lang);
  }

  /** The same, only as kept; null when it has to be asked alone. */
  async function aniFoundKeptIn(card: AniCard, lang: string | undefined, wide: boolean): Promise<MangaFound[] | null> {
    // As kept, even past its time: looking again is left to the warming and to one asked alone,
    // as a page's worth at once would hold up readers' own searches on the sites. One kept
    // without the model's word is made again behind the reader, at the warming's pace.
    const key = aniFoundKey(card.id, lang, wide);
    const kept = await aniFoundMemo.kept(key);
    if (kept === undefined) return null;
    // An old "nowhere": asked alone, which looks again.
    if (oldNone(kept)) return null;
    const found = kept.value;
    if (kept.unasked && !modelsOff()) {
      regroupBehind(key, () => copiesOfCard(card, (q) => self.search(q), lang, wide));
    }
    const right = found.filter((f) => isCardsSeries(card, f));
    // Kept with another series in it: asked alone, which looks for it again.
    if (right.length < found.length) return null;
    return keptRight(right, lang);
  }

  const self: Manga = {
    anilist,
    mal,

    async aniFound(alId, lang, adult) {
      const card = await anilist.card(alId);
      if (card.adult && !adult) throw new ApiError(404, 'anilist_not_found', 'AniList doesn’t have that.');
      const wide = adult || card.adult;
      // In the first of the languages asked it's read in: its page keeps to one.
      for (const one of eachOf(lang)) {
        const found = await aniFoundIn(card, one, wide);
        if (found.length > 0) return found;
      }
      return [];
    },

    async aniFoundKept(alIds, lang, adult) {
      const out: Record<string, MangaFound[]> = {};
      const one = async (alId: number) => {
        const card = await anilist.cardKept(alId);
        if (!card) return;
        if (card.adult && !adult) return;
        const wide = adult || card.adult;
        let found: MangaFound[] = [];
        for (const l of eachOf(lang)) {
          const inOne = await aniFoundKeptIn(card, l, wide);
          // Not known in a language liked better than the rest: asked alone, which looks.
          if (inOne === null) return;
          found = inOne;
          if (found.length > 0) break;
        }
        out[alId] = found;
      };
      await Promise.all(alIds.map(one));
      return out;
    },

    async search(q, onSome) {
      const began = Date.now();
      const same = opts.same ?? null;
      // The known kinds asked, in KNOWN_KINDS' order so the same ask is kept once: a comic is of no
      // known kind, found only by its whole name (wantedKind). Comics alone asks as every kind.
      let kinds: MangaKind[] = [...KNOWN_KINDS];
      const asked = q.kinds;
      if (asked) {
        const known = KNOWN_KINDS.filter((k) => asked.includes(k));
        if (known.length > 0) kinds = known;
      }
      const w: Wanted = { lang: q.lang, sort: q.sort, adult: !!q.adult || !!q.adultOnly, doujinshi: !!q.doujinshi, kinds };
      if (q.adultOnly) w.adultOnly = true;
      if (q.q) w.q = q.q;
      if (q.names) w.names = same ? await same.widen(q.names) : q.names;
      // Top rated is MangaDex's alone: a source lists only its popular and its latest, and its
      // popular in place of a rating made Top rated Popular over again.
      const rated = !w.q && w.sort === 'rated';
      const places: Place[] = [];
      let unlisted = false;
      if (suwayomi && !rated) {
        try {
          places.push(...(await suwayomi.places(w, await gateFor(q.ext, q.off))));
        } catch (err) {
          unlisted = true;
          log.warn({ err }, 'Suwayomi’s sources couldn’t be listed, so the search goes on without them');
        }
      }
      // A search by name asks MangaDex too, unless the reader turned it off. Browsing asks it only
      // when there's no source to browse, and so does a search with nothing else left to ask.
      let askDex = false;
      if (w.q && !q.off?.includes(MANGADEX_SOURCE)) askDex = true;
      if (places.length === 0) askDex = true;
      if (askDex) places.push(dex.place(w));
      // A sheet looking for its series' other copies waits for every place; a reader sees what's come,
      // and only series going by what they searched for, as some sites answer with anything like it.
      let grace: number | null = GRACE;
      if (w.names) grace = null;
      // What's come so far shows the groups known already; the lot's whole waits a moment for the model
      // to group what it hasn't seen together, only the first time (same.ts).
      // A tab (no name searched for) leaves out the cards the model said don't belong, and has the
      // ones it hasn't seen there checked behind the reader (curate.ts).
      const curate = opts.curate ?? null;
      let tab: Tab | null = null;
      if (curate && !w.q && !w.names) tab = { sort: w.sort ?? 'popular', lang: w.lang ?? 'en', kinds, adult: w.adult, adultOnly: !!w.adultOnly, doujinshi: w.doujinshi };
      const shown = (items: MangaFound[]) => {
        let out = items;
        if (same) out = same.known(out);
        if (tab) out = curate!.known(tab, out);
        return withCopiesKind(out).filter((f) => wantedKind(f.card.kind, w));
      };
      let some = onSome;
      if (onSome) some = (items) => onSome(shown(items));
      const lot = await find(places, w.q, q.next, DEADLINE, grace, !w.names, some);
      let items = lot.items;
      if (same) items = await same.settle(items, Math.min(GROUP_WAIT, SEARCH_WITHIN - (Date.now() - began)));
      if (tab) items = await curate!.check(tab, items);
      items = await kinded(items, w);
      const result: MangaSearchResult = { ...lot, items };
      if (unlisted) result.short = true;
      if (w.q && !q.next && items.length === 0) {
        const closest = await closestTo({ q: w.q, adult: w.adult, adultOnly: !!w.adultOnly, kinds }, q.lang);
        if (closest.length > 0) result.closest = closest;
      }
      return result;
    },

    series: (id, adult) => dex.series(id, adult),
    chapters: (id, lang) => dex.chapters(id, lang),
    page: (chapterId, n, saver, quiet) => dex.page(chapterId, n, saver, quiet),
    cover: (mangaId, file, size, early) => dex.cover(mangaId, file, size, early),
    coversFor: (id, freshFor) => covers.listed(id, freshFor),
    async warm() {
      // Side by side: shelving the sources' lists takes a while, and AniList's lists shouldn't wait on it.
      const lists = suwayomi ? warmSources(suwayomi) : dex.warm();
      await Promise.all([lists, warmAniList()]);
    },

    async sourceSeries(id, adult) {
      const s = await onSuwayomi().series(id, adult);
      if (s.kind !== null) return s;
      // Its kind as a search would know it, from no lot but its own.
      const [f] = await known([{ kind: 'source', source: s.source, card: s, ...namesOf([s.title], s.authors) }]);
      if (f.kind !== 'source') return s;
      const out: SourceSeries = { ...s, kind: f.card.kind };
      delete out.guess;
      if (f.card.guess) out.guess = f.card.guess;
      return out;
    },
    sourceChapters: (id) => onSuwayomi().chapters(id),
    sourceCover: (id, size, early) => onSuwayomi().cover(id, Number(size) as CoverWidth, early),
    sourcePages: (chapterId) => onSuwayomi().pages(chapterId),
    sourcePage: (chapterId, page, quiet) => onSuwayomi().page(chapterId, page, quiet),
    down,
    chapterPages: (chapterId) => {
      if (chapterId.startsWith('sw:')) return onSuwayomi().pages(chapterId);
      return dex.pages(chapterId);
    },
    chapterPage: (chapterId, n, quiet) => {
      if (chapterId.startsWith('sw:')) return onSuwayomi().page(chapterId, n, quiet);
      return dex.page(chapterId, n, false, quiet);
    },

    copies: (id, lang) => copyMemo.get(`${id}:${lang}`, () => measureCopies(id, lang)),
    keepPlaces(saved) {
      for (const p of saved.places) placesMemo.set(p.found.card.id, saved);
    },
    async placesOf(id, picks) {
      const saved = await placesMemo.peek(id);
      if (!saved) return null;
      if (!picks) return { ...saved, places: saved.places.filter((p) => !isGone(p.found.card.id)) };
      const gate = await gateFor(picks.ext, picks.off);
      const places: Placed[] = [];
      for (const p of saved.places) {
        if (isGone(p.found.card.id)) continue;
        if (await mayAskPlace(p.found, gate, picks.off)) places.push(p);
      }
      return { ...saved, places };
    },
  };
  return self;
}
