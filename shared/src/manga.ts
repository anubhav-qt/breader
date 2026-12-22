/*
 * Manga through the laptop (server routes/manga.ts): one search across every place it looks
 * (MangaDex and the sources of Breader's Suwayomi server), each series' chapters, and each
 * chapter's pages as pictures. Their own shapes are the server's business; these are what
 * it answers. Scanlation groups made the chapters, so they're credited wherever a chapter is read,
 * and a MangaDex series' official releases are linked from it.
 */

import { decoded } from './entities.ts';

export const MANGA_SORTS = ['relevance', 'popular', 'latest', 'new', 'rated'] as const;
export type MangaSort = (typeof MANGA_SORTS)[number];

/**
 * Where a series is from, as a reader tells them apart: manga (Japan), manhwa (Korea, mostly
 * webtoons), manhua (China) and comics (everywhere else).
 */
export const MANGA_KINDS = ['manga', 'manhwa', 'manhua', 'comics'] as const;
export type MangaKind = (typeof MANGA_KINDS)[number];

/** The kinds a series is shown as. A comic counts as of no known kind, like one no one named. */
export const KNOWN_KINDS: readonly MangaKind[] = ['manga', 'manhwa', 'manhua'];

/**
 * A series' kind as readers are shown it, or null when it has none known: a comic, or one no one
 * named. Such a series is never in Browse's lists; any search by name shows it.
 */
export function knownKind(kind: MangaKind | null | undefined): MangaKind | null {
  if (kind === undefined || kind === null) return null;
  if (!KNOWN_KINDS.includes(kind)) return null;
  return kind;
}

/**
 * How a series of no known kind reads, as Breader guesses from what its site says of it and its
 * pages (server manga/guess.ts): manga, a page at a time, or a long strip, as a manhwa or a manhua.
 */
export type MangaGuess = 'manga' | 'strip';

/** The kind a series is read as: its own (a comic too), else its guess's; a strip reads as a manhwa does. */
export function readsAs(kind: MangaKind | null | undefined, guess: MangaGuess | undefined): MangaKind | null {
  if (kind !== undefined && kind !== null) return kind;
  if (guess === 'manga') return 'manga';
  if (guess === 'strip') return 'manhwa';
  return null;
}

/**
 * The kind a series is shown as: its own, else Manga when that's its guess. A comic shows none, and
 * a strip may be a manhwa or a manhua, so says none either.
 */
export function shownKind(kind: MangaKind | null | undefined, guess: MangaGuess | undefined): MangaKind | null {
  if (kind !== undefined && kind !== null) return knownKind(kind);
  if (guess === 'manga') return 'manga';
  return null;
}

/** Results a search looks at a time in each place, keeping only those that can be read here. */
export const MANGA_PAGE = 10;
/** The furthest into MangaDex's results a search can ask, as it stops at 10,000. */
export const MANGA_LAST_OFFSET = 9_900;

export type MangaRating = 'safe' | 'suggestive' | 'erotica' | 'pornographic';
export const ADULT_RATINGS: MangaRating[] = ['erotica', 'pornographic'];

export interface MangaState {
  /** MangaDex is on, on this server. */
  on: boolean;
}

/** Languages the sites name in another way than MangaDex does. */
const MANGADEX_NAMES: Record<string, string> = { 'zh-hans': 'zh', 'zh-hant': 'zh-hk', 'es-419': 'es-la' };

/** A language's code as MangaDex names it, from any site's: pt-BR is pt-br, es-419 is es-la. */
export function mangaLang(code: string): string {
  const key = code.toLowerCase();
  return MANGADEX_NAMES[key] ?? key;
}

/** The languages an ask names (MangaLangs), the first the one liked best; none for any language. */
export function langsIn(lang: string | undefined): string[] {
  if (!lang) return [];
  return [...new Set(lang.split(',').map(mangaLang))];
}

/** A series as a search lists it. */
export interface MangaCard {
  id: string;
  title: string;
  /** Its cover's file at MangaDex, for /v1/manga/cover/:id/:file. */
  cover: string | null;
  rating: MangaRating;
  status: 'ongoing' | 'completed' | 'hiatus' | 'cancelled' | null;
  year: number | null;
  /** The languages its chapters are in. */
  langs: string[];
  /** The language it was first published in. */
  original: string;
  /** By the language it was first published in. */
  kind: MangaKind;
  authors: string[];
  /** The language a search found every chapter of it readable in here, which its sheet opens in. */
  readIn?: string;
  /** A doujinshi or an anthology, which a search shows only when asked, after the rest. */
  side: boolean;
}

export interface MangaLink {
  /** official: read it where its publisher puts it. store: buy it. info: what trackers say about it. */
  kind: 'official' | 'store' | 'info';
  label: string;
  url: string;
}

export interface MangaSeries extends MangaCard {
  /** Its other names, in other languages and scripts. */
  altTitles: string[];
  /** In English when there's one, as plain text. */
  description: string;
  tags: Array<{ name: string; group: 'genre' | 'theme' | 'format' | 'content' }>;
  demographic: 'shounen' | 'shoujo' | 'josei' | 'seinen' | null;
  artists: string[];
  links: MangaLink[];
  /** Its page on MangaDex, which is credited wherever it's read. */
  page: string;
}

export interface MangaGroup {
  id: string;
  name: string;
}

/** One upload of a chapter, in one language, by one group (or a few together). */
export interface MangaChapter {
  id: string;
  /** Its number as MangaDex writes it ("12", "12.5"), or null for a oneshot. */
  chapter: string | null;
  volume: string | null;
  title: string | null;
  pages: number;
  /** Read on its publisher's own site (MANGA Plus and the like), so there are no pages here. */
  external: string | null;
  groups: MangaGroup[];
  /** When it went up, in ms. */
  at: number;
  /** The first and last chapter in it, when it's several in one ("Ch.1-7 (Batch)"). */
  holds?: [number, number];
}

/** A series on one of Breader's Suwayomi sources, as a search lists it. */
export interface SourceCard {
  /** sw:<source>:<address> (SourceId). */
  id: string;
  title: string;
  /** Its cover through the laptop (/v1/manga/source/:id/cover), or null when it has none. */
  cover: string | null;
  status: MangaCard['status'];
  /** The language its chapters are in, when its source says one. Left out by answers kept before this was sent. */
  readIn?: string;
  /** For adults, by its genres. */
  adult: boolean;
  /** A doujinshi or an anthology, by its genres. */
  side: boolean;
  /** By its genres, or null when they don't say. */
  kind: MangaKind | null;
  /** When kind is none known (comics aside), how it reads by Breader's guess, if it's sure. */
  guess?: MangaGuess;
}

export interface SourceSeries extends SourceCard {
  /** Where it's from: the source's name (Asura Scans). */
  source: string;
  authors: string[];
  description: string;
  genres: string[];
  /** Its page on its source's own site, when there's one. */
  link: string | null;
}

/** A series a place found, and the place's name (source), shown under the title. */
export type MangaFoundIn = { kind: 'mangadex'; source: string; card: MangaCard } | { kind: 'source'; source: string; card: SourceCard };

/** The names a series goes by, as seriesName keys them, to tell it on another site. */
export interface SeriesNames {
  keys: string[];
  /**
   * The main titles of its names that have a subtitle, keyed: "Frieren" of "Frieren: Beyond
   * Journey's End". A series going by one of these is the same only if its people are too (sameNames).
   */
  stems: string[];
  /** Who made it, as personKey keys them, when the place says. */
  people: string[];
  /** An edition its title names (Color), or null. */
  edition: string | null;
}

/**
 * A series a search found, and where. The same series found in two places, or twice in one, is
 * two of these, each naming its own place; they share a key, so the app shows them as one.
 */
export type MangaFound = MangaFoundIn & SeriesNames;

/** An edition named at the end of a title: Haikyu!! (Color), One Piece: Digital Colored Comics. */
const EDITION = /[\s([{:.\-\u2013\u2014]*\b(?:official\s+)?(?:digital\s+)?(?:full[\s-]+)?colou?r(?:ed|ized)?(?:\s+edition)?(?:\s+comics?)?\s*[)\]}]?\s*$/i;

/**
 * A series' name as every site spells it: letters and digits only, in lower case, without accents
 * or a leading The, and with the doubled vowels romaji is spelt both ways shortened (Haikyuu and
 * Haikyu, Shounen and Shonen). An edition named at its end isn't part of the name, but said apart.
 */
export function seriesName(title: string): { key: string; edition: string | null } {
  let edition: string | null = null;
  // One kept from before its HTML codes were read goes by the same name as one kept since.
  const whole = decoded(title);
  let name = whole;
  const named = EDITION.exec(whole);
  if (named && named.index > 0) {
    edition = 'Color';
    name = whole.slice(0, named.index);
  }
  let bare = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  bare = bare.replace(/^\s*the\s+/, '');
  const parts = bare.match(/[\p{L}\p{N}]+/gu);
  if (!parts) return { key: '', edition };
  const key = parts.join('').replace(/uu/g, 'u').replace(/ou/g, 'o');
  return { key, edition };
}

/** Two kinds one series could have: the same, or either not known. */
export function sameKind(a: MangaKind | null, b: MangaKind | null): boolean {
  if (a === null || b === null) return true;
  return a === b;
}

/** Where a name's subtitle starts: "Frieren: Beyond…", "Frieren - Beyond…", "Frieren (Beyond…)". */
const SUBTITLE = /\s*:\s*|\s+[-–—~]\s+|\s*[([]/;
/** A main title this short ("Ao", "One") names too many series to go by. */
const SHORT_STEM = 4;

/**
 * A person's name as every site spells it: its words in lower case, without accents, in any order
 * (Yamada Kanehito, Kanehito YAMADA).
 */
export function personKey(name: string): string {
  const parts = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (!parts) return '';
  return parts.sort().join(' ');
}

/** Every name a series goes by, keyed, and who made it; its edition as its first name says. */
export function namesOf(titles: string[], people: string[] = []): SeriesNames {
  const keys: string[] = [];
  const stems: string[] = [];
  for (const t of titles) {
    const { key } = seriesName(t);
    if (key && !keys.includes(key)) keys.push(key);
    const cut = SUBTITLE.exec(t);
    if (!cut || cut.index === 0) continue;
    const stem = seriesName(t.slice(0, cut.index)).key;
    if (stem.length >= SHORT_STEM && stem !== key && !stems.includes(stem)) stems.push(stem);
  }
  const who: string[] = [];
  for (const p of people) {
    const k = personKey(p);
    if (k && !who.includes(k)) who.push(k);
  }
  let edition: string | null = null;
  if (titles.length > 0) edition = seriesName(titles[0]).edition;
  return { keys, stems: stems.filter((x) => !keys.includes(x)), people: who, edition };
}

/** Whether a's main title is one of b's names: "Attack on Titan - No Regrets" and "Attack on Titan". */
export function namedAfter(a: SeriesNames, b: SeriesNames): boolean {
  return (a.stems ?? []).some((s) => b.keys.includes(s));
}

/**
 * Whether two places' series go by the same name: one of their names, or one's whole name the
 * other's main title ("Frieren", "Frieren: Beyond Journey's End") when someone made both. Without
 * that, "Attack on Titan" would be "Attack on Titan: Before the Fall" too.
 */
export function sameNames(a: SeriesNames, b: SeriesNames): boolean {
  if (a.keys.some((k) => b.keys.includes(k))) return true;
  if (!(a.people ?? []).some((p) => (b.people ?? []).includes(p))) return false;
  return namedAfter(a, b) || namedAfter(b, a);
}

/** A group's key among a series' names (server manga/same.ts): a G, then 12 capitals and digits, which no title keys to. */
export function isGroupKey(k: string): boolean {
  return /^G[0-9A-F]{12}$/.test(k);
}

/**
 * One site's series, and another it lists by that one's name with a subtitle added: two works,
 * whatever else would join them (the original's author credited on the spin-off, a group the model
 * got wrong). Attack on Titan and Attack on Titan - No Regrets, both on Weeb Central.
 */
export function listedApart(a: MangaFound, b: MangaFound): boolean {
  if (a.source !== b.source) return false;
  if (a.keys.some((k) => !isGroupKey(k) && b.keys.includes(k))) return false;
  return namedAfter(a, b) || namedAfter(b, a);
}

/** What a site puts in a oneshot's name: "Tokyo Ghoul (Oneshot)", "Chainsaw Man [One-Shot]". */
const ONESHOT = /[([{]\s*one[\s-]?shot\s*[)\]}]/i;

/** A oneshot: one chapter of its own, never the series it shares names and people with. */
export function isOneshot(title: string): boolean {
  return ONESHOT.test(title);
}

/** Whether this is the same series as those found: the same name, side works with side works, oneshots with oneshots, no clash of kinds, not one site's spin-off of another (listedApart). One card in Browse. */
export function sameSeries(found: MangaFound[], f: MangaFound): boolean {
  if (found.length === 0) return false;
  if (found[0].card.side !== f.card.side) return false;
  if (isOneshot(found[0].card.title) !== isOneshot(f.card.title)) return false;
  for (const x of found) {
    if (!sameKind(x.card.kind, f.card.kind)) return false;
    if (listedApart(x, f)) return false;
  }
  return found.some((x) => sameNames(x, f));
}

/** What a search found as series: each found joins the first series it's the same as (sameSeries), in order. One card in Browse each. */
export function seriesOf(items: MangaFound[]): MangaFound[][] {
  const out: MangaFound[][] = [];
  for (const f of items) {
    const series = out.find((s) => sameSeries(s, f));
    if (series) series.push(f);
    else out.push([f]);
  }
  return out;
}

/** The one known kind a series' copies name, or null when none does. Copies never clash (sameSeries). */
export function kindIn(found: MangaFound[]): MangaKind | null {
  for (const f of found) {
    const kind = knownKind(f.card.kind);
    if (kind !== null) return kind;
  }
  return null;
}

/** This site's series, now known to be of this kind: a guess at it goes. */
export function withKind(f: MangaFound, kind: MangaKind): MangaFound {
  if (f.kind !== 'source') return f;
  const card: SourceCard = { ...f.card, kind };
  delete card.guess;
  return { ...f, card };
}

/** This site's series, with how it reads by Breader's guess, or with no guess when that's null. */
export function withGuess(f: MangaFound, guess: MangaGuess | null): MangaFound {
  if (f.kind !== 'source') return f;
  const card: SourceCard = { ...f.card };
  delete card.guess;
  if (guess !== null) card.guess = guess;
  return { ...f, card };
}

/**
 * Each copy whose site never named its kind, given the kind another copy of the same series names:
 * "The Beginning After the End" on a site that never says is a manhwa as another site says.
 */
export function withCopiesKind(items: MangaFound[]): MangaFound[] {
  const given = new Map<MangaFound, MangaKind>();
  for (const series of seriesOf(items)) {
    const kind = kindIn(series);
    if (kind === null) continue;
    for (const f of series) {
      if (knownKind(f.card.kind) === null) given.set(f, kind);
    }
  }
  return items.map((f) => {
    const kind = given.get(f);
    if (kind === undefined) return f;
    return withKind(f, kind);
  });
}

/** The most names a search for a series' other copies takes (MangaSearchQuery names). */
export const MOST_NAMES = 40;

/** Every name a series goes by where it was found, main titles too, for a search for its other copies. */
export function namesIn(found: MangaFound[]): string[] {
  const out: string[] = [];
  for (const f of found) {
    for (const k of [...f.keys, ...(f.stems ?? [])]) {
      if (k.length === 0 || k.length > 200) continue;
      if (!out.includes(k)) out.push(k);
    }
  }
  return out.slice(0, MOST_NAMES);
}

/**
 * A lot from every place at once, the real series first. Only series every chapter of can be read
 * here (an ongoing one may lack its newest two), so a lot can hold fewer than it looked at, or
 * none. next says where to carry on, or null once every place is done.
 */
export interface MangaSearchResult {
  items: MangaFound[];
  next: string | null;
  /** A place failed or was late, so not every site was asked: what's missing may be there. */
  short?: true;
  /** Nothing goes by what was searched for: the names closest to it, of the series known here (3 at most). */
  closest?: string[];
}

/**
 * A streamed search's events: what's found so far, each time a place brings something, then the
 * whole lot, as a plain search answers it; or what went wrong.
 */
export type MangaSearchEvent =
  | { kind: 'some'; items: MangaFound[] }
  | ({ kind: 'lot' } & MangaSearchResult)
  | { kind: 'error'; status: number; code: string; message: string };

export interface MangaChapters {
  lang: string;
  chapters: MangaChapter[];
}

/**
 * One way to read a series in one place: the uploads of one group that made most of its chapters,
 * or, when no group did, the series as it comes. Its pages are measured on one of its chapters.
 */
export interface MangaCopy {
  /** Null when no one group made most of it. */
  group: MangaGroup | null;
  /** How many of its chapters this copy has. */
  chapters: number;
  /** A page's size in pixels, or null when none could be measured. */
  width: number | null;
  height: number | null;
}

export interface MangaCopies {
  /** How many chapters the series has in this place, so a copy with fewer can say so. */
  chapters: number;
  copies: MangaCopy[];
}

/** A place a series is in, and its copies there as measured: null when they couldn't be. */
export interface Placed {
  found: MangaFound;
  copies: MangaCopies | null;
}

/**
 * Everywhere the walk found a series, each place's copies measured (server manga/prefetch.ts sheet),
 * kept by each place's id so its page shows the copy to read at once. lang: the language MangaDex's
 * copies were measured in.
 */
export interface SavedPlaces {
  places: Placed[];
  lang: string;
}

/*
 * A series' chapters as Read lays them out (frontend books/remote.ts), here so the laptop keeping a
 * library's manga on its disk ahead of its readers (server manga/keeper.ts) keeps the very uploads
 * the app will open.
 */

/** Its number: 12, 12.5; null for a oneshot or an extra. */
export function numberOf(c: { chapter: string | null }): number | null {
  const n = parseFloat(c.chapter ?? '');
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const keyOf = (c: MangaChapter) => {
  const n = numberOf(c);
  return n !== null ? `n${n}` : `x${(c.title ?? '').trim().toLowerCase() || 'oneshot'}`;
};

/** By number, extras after, each as it came. */
const ofSort = (a: MangaChapter, b: MangaChapter) => {
  const x = numberOf(a);
  const y = numberOf(b);
  if (x !== null && y !== null) return x - y || a.at - b.at;
  return x !== null ? -1 : y !== null ? 1 : a.at - b.at;
};

/**
 * One upload of each chapter, in order. Of several, one that can be read here before one read on
 * its publisher's site; then the one by the group picked (the copy it's read in), where it has
 * one; then the one by the group that made the most of the series, so names and style carry on
 * from chapter to chapter; then the newest.
 */
export function pickChapters(all: MangaChapter[], prefer: string | null = null): MangaChapter[] {
  const made = new Map<string, Set<string>>();
  for (const c of all) for (const g of c.groups) {
    if (!made.has(g.id)) made.set(g.id, new Set());
    made.get(g.id)!.add(keyOf(c));
  }
  const weight = (c: MangaChapter) => Math.max(0, ...c.groups.map((g) => made.get(g.id)?.size ?? 0));
  const preferred = (c: MangaChapter) => Number(c.groups.some((g) => g.id === prefer));
  const better = (a: MangaChapter, b: MangaChapter) =>
    Number(!a.external) - Number(!b.external) || preferred(a) - preferred(b) || weight(a) - weight(b) || a.at - b.at;
  const best = new Map<string, MangaChapter>();
  for (const c of all) {
    const k = keyOf(c);
    const had = best.get(k);
    if (!had || better(c, had) > 0) best.set(k, c);
  }
  // Extras after the numbered chapters, as they came.
  return [...best.values()].sort(ofSort);
}

/** A copy filling in, its chapters picked one of each (pickChapters), and the site it's on, to credit with them. */
export interface Fill {
  site: string;
  chapters: MangaChapter[];
}

/**
 * A copy's chapters, picked one of each, with those it hasn't got (or only links to on its
 * publisher's site) from the next copies in turn, credited with the groups that made them, as
 * Breader's own: which site it came from isn't said. Only numbered
 * chapters fill in: extras go by their names, which sites write differently.
 */
export function filledIn(own: MangaChapter[], fills: Fill[]): MangaChapter[] {
  if (!fills.length) return own;
  const at = new Map<string, MangaChapter>();
  for (const c of own) at.set(keyOf(c), c);
  let added = false;
  for (const f of fills) {
    for (const c of f.chapters) {
      if (numberOf(c) === null || c.external) continue;
      const k = keyOf(c);
      const had = at.get(k);
      if (had && !had.external) continue;
      at.set(k, c);
      added = true;
    }
  }
  if (!added) return own;
  return [...at.values()].sort(ofSort);
}

/** A remote manga's place is kept by its chapter's number and its page in it: block = (number × 100 + 1) × PLACE_PER + page. */
export const PLACE_PER = 1000;
export const placeKey = (n: number) => Math.round(n * 100);

/** The number of the chapter a place is in, or null when it names none. It's the same on every site. */
export function placeChapter(pos: { block: number } | undefined | null): number | null {
  if (!pos || pos.block < PLACE_PER) return null;
  return (Math.floor(pos.block / PLACE_PER) - 1) / 100;
}

/*
 * AniList (graphql.anilist.co), through the laptop: Browse's Popular, Trending and Top rated lists,
 * and what a series' page says came before and after it and what's like it. AniList knows series,
 * not where to read them, so a card from it is opened by looking for its names in the places a
 * search looks (the app's found.ts).
 */

/** Browse's lists AniList makes. */
export const ANILIST_SORTS = ['popular', 'trending', 'rated'] as const;
export type AniListSort = (typeof ANILIST_SORTS)[number];

/** The most series one ask may say where they're read (AniListKeptQuery): two of a list's pages. */
export const MOST_KEPT = 60;
/** Each series the server knows where it's read, by its AniList id; one it doesn't is left out, to be asked alone. */
export interface AniListKept {
  found: Record<string, MangaFound[]>;
}

/** A series as AniList has it. */
export interface AniCard {
  id: number;
  /** Its English title, or its romaji one. */
  title: string;
  /** Every name it goes by: romaji, English, native and the rest, to look for it with. */
  names: string[];
  /** Its cover is at /v1/manga/anilist/cover/:id. */
  cover: boolean;
  kind: MangaKind | null;
  /** AniList's format, as words: Manga, One shot, Novel. */
  format: string;
  status: MangaCard['status'];
  year: number | null;
  adult: boolean;
}

/** How a related series is related, from the series' side: its prequel, its sequel. */
export type AniRelation = 'prequel' | 'sequel' | 'parent' | 'side_story' | 'spin_off' | 'alternative' | 'character' | 'summary' | 'other';

export interface AniRelated extends AniCard {
  relation: AniRelation;
}

/**
 * A series the manga walk saved as readable (server manga/shelf.ts): AniList's card, looked up on the
 * sites as its lists' cards are, or a site's own series from the Updated lists, as it was found.
 */
export type SavedSeries = { al: AniCard; found?: undefined } | { al?: undefined; found: MangaFound[] };

/** How many saved series a search shows at a time, and how many found live on the sites. */
export const FIND_STEP = 3;

/** A search's closest saved series, FIND_STEP of them from where it's got to. */
export interface SavedPage {
  items: SavedSeries[];
  /** The search is the whole name of the first: it shows alone until Find more. */
  exact: boolean;
  /** There are more past these. */
  more: boolean;
}

/** A saved series' name, dropping down under Browse's search as it's typed. */
export interface SavedName {
  id: string;
  title: string;
}

export interface AniListPage {
  items: AniCard[];
  /** The next page, or null at the end. */
  next: number | null;
  /** AniList has pages after this one, past where Browse stops (the manga walk goes on). Left out by pages kept before. */
  more?: boolean;
}

/** What AniList says of one series: what's before and after it and beside it, and what's like it. */
export interface AniListAbout extends AniCard {
  related: AniRelated[];
  similar: AniCard[];
}

/*
 * A reader's list on AniList or MyAnimeList, read to bring it into My manga (server manga/lists.ts):
 * each series with where it is on the list and how far they read. Read by user name, with no login:
 * a public list needs none on either site. A MangaBaka list comes the same way, read with the
 * library's MangaBaka login instead (server trackers/bakaList.ts).
 */

/** The lists a reader can bring in. */
export const TRACKERS = ['anilist', 'mal'] as const;
export type Tracker = (typeof TRACKERS)[number];

/** Where a series is on a reader's list, by the names Breader gives them; rereading counts as reading. */
export const LIST_STATUSES = ['reading', 'planning', 'completed', 'paused', 'dropped'] as const;
export type ListStatus = (typeof LIST_STATUSES)[number];

/** A user name as AniList and MyAnimeList allow them: letters, digits, _ and -. */
export const TRACKER_USER = /^[A-Za-z0-9_-]{2,20}$/;

/** A series on a reader's list. */
export interface ListEntry {
  /** Its id on the list it came from: AniList's, MyAnimeList's or MangaBaka's. */
  id: number;
  /** Its title on that list. */
  title: string;
  status: ListStatus;
  /** Chapters read. */
  chapters: number;
  /** Chapters the series has, when the list knows: null while it's still coming out. */
  of: number | null;
  /** When the reader last changed it on their list, in ms; null when the list doesn't say. */
  at: number | null;
  /** AniList's card for it, to find where it's read; null for a MyAnimeList series AniList doesn't know. */
  card: AniCard | null;
}

export interface TrackerList {
  entries: ListEntry[];
  /** MangaBaka's list, asked a page at a time: the next page, null after the last. */
  next?: number | null;
}

/** MyAnimeList ids AniList is asked about at once (a page of its), for their cards. */
export const MOST_MAL_IDS = 50;

/** AniList's cards for MyAnimeList ids: one it doesn't know, or that can't be read here, is left out. */
export interface MalCards {
  cards: Record<string, AniCard>;
}
