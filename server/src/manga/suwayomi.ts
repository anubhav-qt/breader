import { AsyncLocalStorage } from 'node:async_hooks';
import { gzipSync } from 'node:zlib';
import { decoded, langsIn, MANGA_PAGE, mangaLang, namesOf, type MangaChapter, type MangaChapters, type SourceCard, type SourceSeries } from '@breader/shared';
import { freshly, Memo, MemoryStore, near, type Store } from '../lib/cache.ts';
import type { SourceGate } from '../extensions/sources.ts';
import { ApiError } from '../lib/errors.ts';
import { log } from '../log.ts';
import { namesSite, staysOnSite } from './address.ts';
import type { Cover, Covers, CoverWidth } from './covers.ts';
import { pictureType, type Disk, type Picture, type Pooled } from './disk.ts';
import { namedLike, wantedKind, wantedName, wantedSide, type Found, type Lot, type Place, type Wanted } from './find.ts';
import { adultGenre, kindGenre, neverGenre, sideGenre, sideTitle, web } from './genres.ts';
import { guessOf, saidLean, type Said } from './guess.ts';
import { EngineAway, siteFailed, type Down } from './down.ts';
import { Busy, Gate, Pace } from './pace.ts';
import { plain } from './plain.ts';
import { unbatched } from './ranges.ts';
import { caughtUp, firstMissing, highest } from './readable.ts';
import { Speeds } from './speed.ts';

/*
 * The sources of Breader's own Suwayomi server (SUWAYOMI_URL): each extension installed there is a
 * place a search looks (find.ts), and its series are read through here, the same for every reader.
 * Suwayomi fetches from each site as its extension says, keeping to that site's own limits; on top
 * of that, Breader asks each source no faster than it asks MangaDex. As with MangaDex, a search
 * shows only series every chapter of can be read (readable.ts), never one tagged loli or shota,
 * those for adults only with 18+, doujinshi and anthologies only when asked, and only the kinds
 * asked for. Each series is judged by its own genres: a site that has some series for adults
 * isn't kept out whole. Pages and covers are kept on disk.
 *
 * Browsing reads each English source's shelves: its Popular and Updated lists, a few hundred series
 * deep, every one checked ahead of readers (warm), so Browse is shown them without asking the site
 * anything, however slow it is. Some sites let only so many calls through, so a lot that does ask
 * one is timed (speed.ts), and browsing past a shelf, or a source with none yet, leaves out a source
 * too slow, or keeps the quickest when every one is; a search by name asks every one.
 *
 * A series goes by its source and its address on the site (sw:<source>:<address>), and a chapter
 * by its series' and its own address, never by the number one Suwayomi has it by: so any Suwayomi
 * reads it, the laptop's or the one the fallback asks while the laptop is away. One that hasn't the
 * series yet takes it in from its site by its address.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** How long lists, series, chapters and verdicts are kept on past their time, as MangaDex's are (mangadex.ts). */
const KEPT = 3 * DAY;
/** How long a chapter's pages are kept on: reopened in a week, it opens without asking the site first. */
const PAGES_KEPT = 7 * DAY;
/**
 * How long a lot it hasn't seen may take a source for it to be browsed, past its shelves or before
 * it has any. A lot waits only so long for each place (find.ts), and one that's late shows with the
 * next.
 */
const BROWSE_WITHIN = 25_000;
/** How many of a list's series a shelf looks at: Browse's first screens of every kind, and a good way past. */
const SHELF = 300;
/** The most series a lot takes from each shelf: with two or three sources, some 50 cards of any one kind. */
const SHELF_LOT = 40;
/** Series checked at once for a shelf, so a reader's own calls to that site never wait long behind them. */
const SHELVING = 3;
/** Suwayomi's own folder of files, not a site: never a place to look. */
const LOCAL = '0';
/** The calls a lot is making of its source's site, counted as they're made, to time it by (lot()). */
const tally = new AsyncLocalStorage<{ calls: number }>();

const STATUS = new Map<string, SourceCard['status']>([
  ['ONGOING', 'ongoing'],
  ['COMPLETED', 'completed'],
  ['PUBLISHING_FINISHED', 'completed'],
  ['CANCELLED', 'cancelled'],
  ['ON_HIATUS', 'hiatus'],
]);

/** How often the source list may be fetched again for a reader's own source it lacks. */
const REFETCH_MS = 60_000;
/** While Suwayomi is away, it's asked this often whether it's back. */
const BACK_MS = 5_000;
/** How long it may take to say it's well: it asks no site, so slower than this it isn't. */
const WELL_MS = 5_000;
/** Copies marked down this long before Suwayomi was seen away are its doing too: it goes slowly, its last pictures failing first. */
const GOING_MS = 2 * MINUTE;
/** Away this long, it's no restart: the app is told as for a site, and reads the series from another copy meanwhile. */
const RESTART_MS = 3 * MINUTE;
/** A chapter's page list asked for this lately is as the site has it: a picture failing isn't a moved page. */
const LISTED_FRESH_MS = 60_000;
/**
 * How long a chapter's new address is known by its old one (movedIn), from the last time its series'
 * list was made. Lost sooner (Redis full or emptied), it's found again by the list kept, which has the old
 * ids; with that gone too, the list gives the new ids: all of it reads, only what goes by an old id
 * (a download, pages kept) no longer matches.
 */
const MOVED_KEPT = 365 * DAY;
/** What an extension says of a chapter whose address its site no longer uses ("Refresh manga"). */
const OLD_ADDRESS = /\brefresh\b.*\b(?:manga|entry|series|chapters?)\b/i;
const SOURCES = 'query { sources { nodes { id name lang supportsLatest extension { pkgName } } } }';
const SITES = 'query { sources { nodes { id baseUrl } } }';
const SEARCH = 'mutation($input: FetchSourceMangaInput!) { fetchSourceManga(input: $input) { hasNextPage mangas { id title url } } }';
const SERIES = 'mutation($id: Int!) { fetchManga(input: { id: $id }) { manga { id title url status genre author artist description realUrl source { id name } } } }';
const CHAPTERS = 'mutation($id: Int!) { fetchChapters(input: { mangaId: $id }) { chapters { id url name chapterNumber scanlator uploadDate sourceOrder } } }';
const PAGES = 'mutation($id: Int!) { fetchChapterPages(input: { chapterId: $id }) { pages } }';
// These three ask only what Suwayomi has already, not the site: a series and a chapter by their addresses, and a series' chapters.
const SERIES_AT = 'query($source: LongString!, $url: String!) { mangas(condition: { sourceId: $source, url: $url }) { nodes { id } } }';
const CHAPTER_AT = 'query($series: Int!, $url: String!) { chapters(condition: { mangaId: $series, url: $url }) { nodes { id } } }';
const CHAPTERS_HAD = 'query($series: Int!) { chapters(condition: { mangaId: $series }) { nodes { url name chapterNumber scanlator } } }';
// And this one what a number names just now: a Suwayomi that starts afresh (Azure's, asleep when
// unused, ADR 0004) numbers its series again.
const SERIES_IS = 'query($id: Int!) { mangas(condition: { id: $id }) { nodes { url sourceId } } }';
// A series taken in from a backup of it alone (bring()), then out of Suwayomi's library.
const RESTORE = 'mutation($backup: Upload!) { restoreBackup(input: { backup: $backup }) { id } }';
const RESTORED = 'query($id: String!) { restoreStatus(id: $id) { state } }';
const OUT_OF_LIBRARY = 'mutation($id: Int!) { updateManga(input: { id: $id, patch: { inLibrary: false } }) { manga { id } } }';
/** Only the page pictures Suwayomi serves. */
const PAGE_PATH = /^\/api\/v1\/manga\/\d+\/chapter\/\d+\/page\/\d+$/;

interface Reply<T> {
  data?: T | null;
  errors?: Array<{ message?: string }>;
}
interface RawSource {
  id: string;
  name: string;
  lang: string;
  supportsLatest: boolean;
  /** The extension that gives it. */
  extension: { pkgName: string } | null;
}
/** A series a list has, by the number Suwayomi has it by, and its address on the site. */
interface Listed {
  id: number;
  title: string;
  url: string;
}
interface SearchPage {
  mangas: Listed[];
  hasNextPage: boolean;
}
interface RawSeries {
  id: number;
  title: string;
  url: string;
  status: string;
  genre: string[];
  author: string | null;
  artist: string | null;
  description: string | null;
  realUrl: string | null;
  source: { id: string; name: string } | null;
}
interface RawChapter {
  id: number;
  url: string;
  name: string;
  /** -1 when it has none. */
  chapterNumber: number;
  scanlator: string | null;
  uploadDate: string;
  sourceOrder: number;
}

/** A source's lists Browse shows: Popular, and Updated (New too) when it has one. */
type List = 'POPULAR' | 'LATEST';

/** A series on a shelf: its card, and the name it goes by there. */
interface Shelved {
  card: SourceCard;
  names: string[];
  /** Its author and artist; not on shelves kept from before they were. */
  people?: string[];
}

/**
 * One of a source's lists, as far as SHELF series, in its order. Only series that can be shown at
 * all are on it, 18+ and doujinshi of every kind too, as what a reader asks for is picked from it.
 */
interface Shelf {
  items: Shelved[];
  /** The list's page after the last one shelved, or null when the list ended there. */
  more: number | null;
}

/** Each by its id (SourceId: sw:<source>:<address>, and a chapter's own address after it). */
export interface Suwayomi {
  /** A place for each source a search looks in; gate: which extensions it may ask, every one without. */
  places(w: Wanted, gate?: SourceGate): Promise<Place[]>;
  /** Whether a series' site may be asked through gate, by its id: false for one not on this Suwayomi. */
  mayAskFor(id: string, gate: SourceGate): Promise<boolean>;
  series(id: string, adult: boolean): Promise<SourceSeries>;
  /** What a series' site says of it, for the kind guess (guess.ts), 18+ or not. */
  said(id: string): Promise<Said>;
  chapters(id: string): Promise<MangaChapters>;
  /** How many pages a chapter has. */
  pages(chapterId: string): Promise<number>;
  /** Page n of a chapter, from 0. */
  /** quiet: not counted as read (disk.ts). */
  page(chapterId: string, n: number, quiet?: boolean): Promise<Picture>;
  /** A series' cover at a width; early: the prefetch's (covers.ts). */
  cover(id: string, width: CoverWidth, early?: number): Promise<Cover>;
  /** Shelves every English source's Popular and Updated lists ahead of readers, their covers too; gate as places'. */
  warm(gate?: SourceGate): Promise<void>;
}

export interface SuwayomiOptions {
  url: string;
  /** Where pages are kept. */
  disk: Disk;
  covers: Covers;
  fetch?: typeof fetch;
  /** Calls a window to each source. Tests go faster. */
  pace?: [number, number];
  /** Where its answers are kept: Redis, when the server has one. Without, in memory. */
  store?: Store | null;
  /** How long a lot it hasn't seen may take a source for it to be browsed (BROWSE_WITHIN). Tests go faster. */
  browseWithin?: number;
  /**
   * A chapter's page from the storage pool (manga/pool.ts), asked before the site; null when the
   * pool hasn't it. Full size pages only.
   */
  pooled?: Pooled | null;
  /** Copies whose pages stopped coming (down.ts): the first picture the site won't send marks its copy, whose pictures then fail at once. */
  down?: Down | null;
  /** How often Suwayomi is asked whether it's back (BACK_MS). Tests go faster. */
  askBackEvery?: number;
}

const notFound = () => new ApiError(404, 'manga_not_found', 'That series isn’t there any more.');
/** A chapter whose address its site no longer uses: not there by it, and no fault of the site's (never down). */
class OldAddress extends ApiError {}
const oldAddress = () => new OldAddress(404, 'manga_not_found', 'That chapter isn’t there any more.');
const noPage = () => new ApiError(404, 'manga_not_found', 'That chapter has no page there.');
const busy = () => new ApiError(503, 'manga_busy', 'That source is busy just now. Try again in a minute.');
const unreachable = () => new ApiError(503, 'manga_unreachable', 'Breader can’t reach that source just now. Try again in a minute.');
const refused = () => new ApiError(503, 'manga_source_down', 'That source isn’t answering just now. Try again later.');
const adultOnly = () => new ApiError(403, 'manga_adult', 'This series is for adults. Turn on Show 18+ to see it.');

/**
 * Suwayomi's address, and the login it asks for, when it has one: https://user:password@host, as
 * the one the fallback reads through over the open internet. The login goes as a header, as fetch takes
 * no address with one in it.
 */
export function suwayomiAddress(url: string): { base: string; login: Record<string, string> } {
  const u = new URL(url);
  const login: Record<string, string> = {};
  if (u.username) {
    const pair = `${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`;
    login.authorization = `Basic ${Buffer.from(pair).toString('base64')}`;
  }
  u.username = '';
  u.password = '';
  return { base: u.toString().replace(/\/+$/, ''), login };
}

/** A call given up on for taking too long, rather than refused or cut off. */
function tooSlow(err: unknown): boolean {
  return err instanceof Error && err.name === 'TimeoutError';
}

/** The sources that are sites. */
function sitesOf(sources: RawSource[]): RawSource[] {
  return sources.filter((s) => s.id !== LOCAL);
}

/** What Suwayomi said went wrong, without the trace that follows. */
function firstLine(message: string | undefined): string {
  const line = String(message ?? '').split(/\r?\n/)[0];
  return line.replace(/^Exception while fetching data \([^)]*\) : /, '').slice(0, 300);
}

/** An address on a site, as it goes in an id: base64url, which is safe in a path. */
function encoded(address: string): string {
  return Buffer.from(address, 'utf8').toString('base64url');
}

function address(part: string): string {
  return Buffer.from(part, 'base64url').toString('utf8');
}

/** A series' id, the same on every Suwayomi: its source, and its address there. */
export function seriesId(source: string, url: string): string {
  return `sw:${source}:${encoded(url)}`;
}

/** One of its chapters' ids: the series', and the chapter's own address. */
export function chapterId(series: string, url: string): string {
  return `${series}:${encoded(url)}`;
}

/** What an id names: a series, by its source and address, and maybe one of its chapters. */
interface SourceRef {
  source: string;
  url: string;
  /** The series' id. */
  series: string;
  /** The chapter's address, when it names one. */
  chapter: string | null;
}

const SOURCE_REF = /^sw:(\d{1,20}):([\w-]{1,400})(?::([\w-]{1,400}))?$/;

/** What an id names. Not one at all, it names nothing there is. */
function refOf(id: string): SourceRef {
  const m = SOURCE_REF.exec(id);
  if (!m) throw notFound();
  let chapter: string | null = null;
  if (m[3]) chapter = address(m[3]);
  const url = address(m[2]);
  return { source: m[1], url, series: seriesId(m[1], url), chapter };
}

/** What a series' id names, from its source and address. */
function seriesRef(source: string, url: string): SourceRef {
  return { source, url, series: seriesId(source, url), chapter: null };
}

/** A number as protobuf writes it: seven bits a byte, the lowest first, the top bit saying more follow. */
function varint(n: bigint): Buffer {
  const bytes: number[] = [];
  let rest = n;
  while (rest > 127n) {
    bytes.push(Number(rest & 127n) | 128);
    rest >>= 7n;
  }
  bytes.push(Number(rest));
  return Buffer.from(bytes);
}

/** A protobuf field holding a number. */
function numberField(field: number, n: bigint): Buffer {
  return Buffer.concat([varint(BigInt(field << 3)), varint(n)]);
}

/** A protobuf field holding bytes: a string, or a message inside. */
function bytesField(field: number, data: Buffer): Buffer {
  return Buffer.concat([varint(BigInt((field << 3) | 2)), varint(BigInt(data.length)), data]);
}

/**
 * A Mihon backup of one series, gzipped, with all Suwayomi needs to take it in: its source and its
 * address (Backup.backupManga, field 1, whose source and url are fields 1 and 2).
 */
export function backupOf(source: string, url: string): Buffer {
  const series = Buffer.concat([numberField(1, BigInt(source)), bytesField(2, Buffer.from(url, 'utf8'))]);
  return gzipSync(bytesField(1, series));
}

/** Its name, its HTML codes as letters ("Boner&#8217;s Ark"). */
function titleOf(m: Pick<RawSeries, 'title'>): string {
  return decoded(m.title).trim() || 'Untitled';
}

/** The one language a source is in; null for one in many (all, other), or in none MangaDex could name. */
function oneLang(source: Pick<RawSource, 'lang'>): string | null {
  const lang = mangaLang(source.lang);
  if (lang === 'all') return null;
  if (/^[a-z]{2,3}(-[a-z]{2,3})?$/.test(lang)) return lang;
  return null;
}

/** A source's card with the language it's read in, when its source is in one. */
function inItsLang(card: SourceCard, source: Pick<RawSource, 'lang'>): SourceCard {
  const readIn = oneLang(source);
  if (readIn === null) return card;
  return { ...card, readIn };
}

function cardOf(m: RawSeries, source: string): SourceCard {
  let status: SourceCard['status'] = null;
  const known = STATUS.get(m.status);
  if (known) status = known;
  const id = seriesId(source, m.url);
  const card: SourceCard = {
    id,
    title: titleOf(m),
    cover: `/v1/manga/source/${id}/cover`,
    status,
    adult: adultGenre(m.genre),
    side: sideGenre(m.genre) || sideTitle(m.title),
    kind: kindGenre(m.genre),
  };
  // One whose genres name no kind gets a guess by what its site says of it (guess.ts); a comic none.
  if (card.kind !== null) return card;
  const guess = guessOf(saidLean(saidOf(m)));
  if (guess !== null) card.guess = guess;
  return card;
}

/** What the site says of a series, for the kind guess. */
function saidOf(m: Pick<RawSeries, 'title' | 'author' | 'artist' | 'genre' | 'description'>): Said {
  return { title: m.title, author: m.author, artist: m.artist, genres: m.genre, description: m.description };
}

/** Its author and artist, each named once. */
function people(m: RawSeries): string[] {
  const out: string[] = [];
  for (const field of [m.author, m.artist]) {
    for (const name of (field ?? '').split(',')) {
      const clean = name.trim();
      if (clean && !out.includes(clean)) out.push(clean);
    }
  }
  return out;
}

/**
 * A chapter's name without the number it starts with, which the reader shows already: "Ch. 4 - Message"
 * is "Message", and "Chapter 4" is no title at all. A name that's only its number is none, and so
 * is a site's stand-in for one it doesn't have ("Unknown", "N/A").
 */
const NO_TITLE = /^(?:unknown|untitled|n\/?a|none|null|-+)$/i;

export function chapterTitle(name: string, n: number): string | null {
  const t = name.trim();
  if (NO_TITLE.test(t)) return null;
  if (n < 0) return t || null;
  const num = String(n).replace('.', '\\.');
  const lead = new RegExp(`^(?:vol(?:ume)?\\.?\\s*\\d+\\s*[-:,.]?\\s*)?(?:ch(?:apter|ap)?|ep(?:isode)?)\\.?\\s*0*${num}(?!\\d|\\.\\d)\\s*(?:[-:|.\\u2013\\u2014]\\s*)?`, 'i');
  const only = new RegExp(`^0*${num}$`);
  if (only.test(t)) return null;
  const rest = t.replace(lead, '').trim();
  return rest && !NO_TITLE.test(rest) ? rest : null;
}

/** A chapter of a series, by the series' id. */
function chapterOf(c: RawChapter & { holds: [number, number] | null }, series: string): MangaChapter {
  let chapter: string | null = null;
  if (c.chapterNumber >= 0) chapter = String(c.chapterNumber);
  const groups = [];
  const by = c.scanlator?.trim();
  if (by) groups.push({ id: by, name: by });
  let at = Number(c.uploadDate);
  if (!Number.isFinite(at)) at = 0;
  let title = chapterTitle(decoded(c.name), c.chapterNumber);
  if (c.holds) title = decoded(c.name).trim();
  // Its pages are counted once it's opened (/v1/manga/source/chapter/:id).
  const out: MangaChapter = { id: chapterId(series, c.url), chapter, volume: null, title, pages: 0, external: null, groups, at };
  if (c.holds) out.holds = c.holds;
  return out;
}

/** A tag in brackets at the start of a title ("(1r0n) f2"), a scanlator's mark more than a title. */
const TAG = /^\s*[([{][^)\]}]{1,24}[)\]}]\s*/;

/**
 * A source's chapters cleaned of what it fills in when it doesn't know (MangaFire is the worst):
 * a "title" that's the same on many chapters, or a scanlator's tag with a scrap after it, and the
 * date Suwayomi fetched them written as the day each came out, when nearly all came out that day.
 * "Official" and "unofficial" stay as they are, two copies of the series to choose between.
 */
export function tidy(chapters: MangaChapter[]): MangaChapter[] {
  const lower = (t: string | null) => t?.toLowerCase() ?? null;
  const counts = new Map<string, number>();
  const bump = (k: string | null) => { if (k) counts.set(k, (counts.get(k) ?? 0) + 1); };
  const tags = new Map<string, number>();
  for (const c of chapters) {
    bump(lower(c.title));
    const tag = c.title?.match(TAG)?.[0].trim().toLowerCase();
    if (tag) tags.set(tag, (tags.get(tag) ?? 0) + 1);
  }
  const days = new Map<number, number>();
  for (const c of chapters) if (c.at > 0) days.set(Math.floor(c.at / DAY), (days.get(Math.floor(c.at / DAY)) ?? 0) + 1);
  let fetched: number | null = null;
  for (const [day, n] of days) if (chapters.length >= 3 && n >= 0.8 * chapters.length) fetched = day;
  return chapters.map((c) => {
    let title = c.title;
    if (title && (counts.get(title.toLowerCase()) ?? 0) >= 3) title = null;
    const tag = title?.match(TAG)?.[0];
    if (title && tag && (tags.get(tag.trim().toLowerCase()) ?? 0) >= 3) {
      const rest = title.slice(tag.length).trim();
      title = rest.length > 2 ? rest : null;
    }
    let at = c.at;
    if (fetched !== null && Math.floor(at / DAY) === fetched) at = 0;
    const groups = c.groups.map((g) => (/^(un)?official$/i.test(g.name) ? { ...g, name: g.name[0].toUpperCase() + g.name.slice(1).toLowerCase() } : g));
    return { ...c, title, at, groups };
  });
}

/** What tells a chapter from its series' others, but for its address. */
type Known = Pick<RawChapter, 'url' | 'name' | 'chapterNumber' | 'scanlator'>;

/** A chapter in a list kept or given, by the same things. */
function knownOf(c: MangaChapter): Known {
  let chapterNumber = -1;
  if (c.chapter !== null) chapterNumber = Number(c.chapter);
  return { url: refOf(c.id).chapter ?? '', name: c.title ?? '', chapterNumber, scanlator: c.groups[0]?.name ?? null };
}

/** The addresses in a list by what each chapter goes by, those that go by nothing left out. */
function addressesBy(list: Known[], by: (c: Known) => string | null): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const c of list) {
    const key = by(c);
    if (key === null) continue;
    const same = out.get(key);
    if (same) same.push(c.url);
    else out.set(key, [c.url]);
  }
  return out;
}

/**
 * The chapters a site gave another address (MangaFire did all of its, 2026-12-17), each old address with its
 * new one, by a series' chapters as they were and as they are now. The same chapter is the only
 * one of its number in both, or, where a number has several, the only one with its number, name and
 * scanlator. One that could be either of two is left out.
 */
export function movedIn(before: Known[], now: Known[]): Array<[string, string]> {
  const had = new Set(before.map((c) => c.url));
  const listed = new Set(now.map((c) => c.url));
  const moved = new Map<string, string>();
  const match = (by: (c: Known) => string | null) => {
    const after = addressesBy(now, by);
    for (const [key, was] of addressesBy(before, by)) {
      const is = after.get(key) ?? [];
      if (was.length !== 1 || is.length !== 1) continue;
      if (listed.has(was[0]) || had.has(is[0])) continue;
      moved.set(was[0], is[0]);
    }
  };
  match((c) => (c.chapterNumber >= 0 ? String(c.chapterNumber) : null));
  match((c) => JSON.stringify([c.chapterNumber, c.name, c.scanlator]));
  return [...moved];
}

/** By number, oldest first, those without one first of all. */
function byNumber(a: RawChapter, b: RawChapter): number {
  if (a.chapterNumber !== b.chapterNumber) return a.chapterNumber - b.chapterNumber;
  return a.sourceOrder - b.sourceOrder;
}

/** The list a browse shows of a source: Updated and New its latest, when it has one, or else its popular. */
function listOf(source: RawSource, w: Wanted): List {
  const newest = w.sort === 'latest' || w.sort === 'new';
  if (newest && source.supportsLatest) return 'LATEST';
  return 'POPULAR';
}

/**
 * A series a search wants by its card and names: 18+ only when asked (or 18+ alone), doujinshi as
 * wantedSide says, and only the kinds asked. A search by name keeps every kind: one of a kind not
 * asked still tells another site's copy of it its kind, and goes after (index.ts, kinded).
 */
function wants(card: SourceCard, names: string[], w: Wanted): boolean {
  if (card.adult && !w.adult) return false;
  if (!card.adult && w.adultOnly) return false;
  if (card.side && !wantedSide(names, w)) return false;
  if (w.q) return true;
  return wantedKind(card.kind, w);
}

/**
 * Whether a search goes on past this page of a site's. A search by name goes on only while a page
 * has a series going by it (namedLike): a site whose search takes any word turns up page after page
 * of others, and would be asked for ever with nothing to show. Browsing, and looking for one
 * series' copies, always go on.
 */
function worthGoingOn(listed: Array<{ title: string }>, w: Wanted): boolean {
  if (!w.q) return true;
  if (w.names) return true;
  for (const x of listed) {
    if (namedLike(w.q, namesOf([titleOf(x)]).keys)) return true;
  }
  return false;
}

/** fn for each of these, `n` at a time, the answers in their order. */
async function inTurn<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const one = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, one));
  return out;
}

export function makeSuwayomi(opts: SuwayomiOptions): Suwayomi {
  const fetchFn = opts.fetch ?? fetch;
  const { base, login } = suwayomiAddress(opts.url);
  const [count, per] = opts.pace ?? [4, 1000];
  const paces = new Map<string, Pace>();
  const images = new Gate(8, 30_000, { name: 'suwayomi:img' });
  const speeds = new Speeds();
  const within = opts.browseWithin ?? BROWSE_WITHIN;
  /** Whether each source timed was quick enough to browse, to say so when that changes. */
  const browsing = new Map<string, boolean>();
  let warming = false;

  /** Answers of a kind, kept so long (and on until `keep`): in the store when there's one, or else in memory, up to `max` of them. */
  function memo<T>(kind: string, ttl: number, max: number, keep = ttl): Memo<T> {
    return new Memo<T>(near(opts.store, max), `manga:v2:sw-${kind}`, ttl, keep);
  }
  // Kept as source-list: those kept as sources before had no extension.
  const sourceList = memo<RawSource[]>('source-list', 10 * MINUTE, 1, KEPT);
  const searches = memo<SearchPage>('search', 10 * MINUTE, 300, KEPT);
  const seriesMemo = memo<RawSeries>('series', 6 * HOUR, 3000, KEPT);
  const chapterLists = memo<MangaChapter[]>('chapters', 10 * MINUTE, 300, KEPT);
  const verdicts = memo<boolean>('readable', DAY, 20_000, KEPT);
  const pageLists = memo<string[]>('pages', 10 * MINUTE, 2000, PAGES_KEPT);
  /** When each chapter's page list, and each series' chapters, were last asked of Suwayomi, by id, the latest 2000. */
  const listedAt = new Map<string, number>();
  function noteListed(id: string) {
    listedAt.delete(id);
    listedAt.set(id, Date.now());
    if (listedAt.size <= 2000) return;
    const oldest = listedAt.keys().next().value;
    if (oldest !== undefined) listedAt.delete(oldest);
  }
  function justListed(id: string): boolean {
    return Date.now() - (listedAt.get(id) ?? 0) < LISTED_FRESH_MS;
  }
  /** Each series' chapters given another address (movedIn), in the store, so every API copy finds them. */
  const movedStore = near(opts.store, 2000);
  /** The series whose chapters are being fetched from their site, by id. */
  const listing = new Map<string, Promise<MangaChapter[]>>();
  const shelfMemo = memo<Shelf>('shelf', KEPT, 50);
  /** The shelves, as read or last made: this process is the only one making them. */
  const shelves = new Map<string, Shelf>();
  /**
   * The numbers this Suwayomi has each series by, by their ids: kept in memory only, as they're
   * this Suwayomi's own, and asking it again costs nothing of the site.
   */
  // Suwayomi's own ids: another install has others, so they're never kept for good (lib/archive.ts).
  const localSeries = new Memo<number>(new MemoryStore(100_000), 'sw-local-series', 30 * DAY, 30 * DAY, false);
  /** Series being taken in, one at a time (bring()). */
  let bringing: Promise<unknown> = Promise.resolve();

  function paceOf(source: string): Pace {
    let pace = paces.get(source);
    if (!pace) {
      pace = new Pace(count, per, 20_000, { name: `suwayomi:${source}` });
      paces.set(source, pace);
    }
    return pace;
  }

  /** Since when Suwayomi itself hasn't answered; null while it does. */
  let awaySince: number | null = null;

  /** Suwayomi itself didn't answer: watched for from now on, till it's back. */
  function engineAway(): EngineAway {
    const now = Date.now();
    if (awaySince === null) {
      awaySince = now;
      void waitForIt(now);
    }
    let code = 'manga_engine_away';
    if (now - awaySince > RESTART_MS) code = 'manga_unreachable';
    return new EngineAway(503, code, 'Breader can’t reach that source just now. Try again in a minute.');
  }

  /** Asks Suwayomi every few seconds until it answers, then clears the copies marked down as it went away. */
  async function waitForIt(since: number): Promise<void> {
    let back = false;
    while (!back) {
      await new Promise<void>((done) => setTimeout(done, opts.askBackEvery ?? BACK_MS).unref());
      back = await isWell();
    }
    awaySince = null;
    log.info({ seconds: Math.round((Date.now() - since) / 1000) }, 'Suwayomi answers again');
    await opts.down?.forgive(since - GOING_MS);
  }

  let asking: Promise<boolean> | null = null;
  /** Whether Suwayomi is up and has its sources, asked once for however many want to know at once. */
  function isWell(): Promise<boolean> {
    if (!asking) {
      asking = askWell().finally(() => { asking = null; });
    }
    return asking;
  }

  async function askWell(): Promise<boolean> {
    try {
      const res = await fetchFn(`${base}/api/graphql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', ...login },
        body: JSON.stringify({ query: SOURCES, variables: {} }),
        signal: AbortSignal.timeout(WELL_MS),
      });
      const body = (await res.json()) as Reply<{ sources: { nodes: RawSource[] } }>;
      return sitesOf(body.data?.sources.nodes ?? []).length > 0;
    } catch {
      return false;
    }
  }

  /**
   * What a page failed of: its site, unless Suwayomi isn't well either. It answers 503 for both, and
   * its own slowness looks like a site's.
   */
  async function blamed(e: unknown): Promise<unknown> {
    if (!siteFailed(e)) return e;
    if (await isWell()) return e;
    return engineAway();
  }

  /** A GraphQL call, taking a turn from the source it asks of, when it asks one. */
  async function ask<T>(query: string, variables: Record<string, unknown>, source: string | null): Promise<T> {
    if (source !== null) {
      try {
        await paceOf(source).take();
      } catch {
        throw busy();
      }
      const counting = tally.getStore();
      if (counting) counting.calls += 1;
    }
    let body: Reply<T> | null = null;
    try {
      const res = await fetchFn(`${base}/api/graphql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', ...login },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(30_000),
      });
      body = (await res.json()) as Reply<T>;
    } catch (err) {
      log.warn({ err }, 'Suwayomi didn’t answer');
      // Too slow over a site's answer is the site's slowness; anything else is Suwayomi's own.
      if (source !== null && tooSlow(err)) throw unreachable();
      throw engineAway();
    }
    const error = body?.errors?.[0];
    if (error) {
      const said = firstLine(error.message);
      // The site said to slow down: nothing more is asked of it for a minute.
      if (source !== null && /\b429\b/.test(said)) {
        paceOf(source).hold(Date.now() + MINUTE);
        throw busy();
      }
      if (query === PAGES && OLD_ADDRESS.test(said)) throw oldAddress();
      log.warn({ source, said }, 'a Suwayomi source refused');
      throw refused();
    }
    if (!body?.data) throw engineAway();
    return body.data;
  }

  async function fetchSources(): Promise<RawSource[]> {
    const r = await ask<{ sources: { nodes: RawSource[] } }>(SOURCES, {}, null);
    const sites = sitesOf(r.sources.nodes);
    // None yet, as while it starts: not kept, and a search without them says it's short.
    if (sites.length === 0) throw engineAway();
    return sites;
  }

  const sources = () => sourceList.get('all', fetchSources);

  /** When the list was last fetched again for a reader's own source it lacked. */
  let refetchedAt = 0;

  /**
   * The sources, for a search with this gate: fetched again when one of the reader's own isn't on
   * the list kept, as it was installed since, but only once a minute, as one may never come.
   */
  async function sourcesFor(gate: SourceGate | undefined): Promise<RawSource[]> {
    const all = await sources();
    if (!gate || gate.own.size === 0) return all;
    const listed = new Set(all.map(pkgOf));
    let lacking = false;
    for (const pkg of gate.own) {
      if (!listed.has(pkg)) lacking = true;
    }
    if (!lacking) return all;
    const now = Date.now();
    if (now - refetchedAt < REFETCH_MS) return all;
    refetchedAt = now;
    return sourceList.get('all', fetchSources, true);
  }

  /** The language a source's chapters are in: English for one in many. */
  async function langOf(source: string): Promise<string> {
    const all = await sources();
    const s = all.find((x) => x.id === source);
    if (!s) return 'en';
    return oneLang(s) ?? 'en';
  }

  /** The number Suwayomi has a series by, when it has it already. */
  async function seriesAt(ref: SourceRef): Promise<number | null> {
    const r = await ask<{ mangas: { nodes: Array<{ id: number }> } }>(SERIES_AT, { source: ref.source, url: ref.url }, null);
    const first = r.mangas.nodes[0];
    if (!first) return null;
    return first.id;
  }

  /**
   * The number Suwayomi has a series by. One it hasn't, found on another Suwayomi, is taken in from
   * its site by its address first.
   */
  function localSeriesOf(ref: SourceRef, fresh = false): Promise<number> {
    if (ref.source === LOCAL) return Promise.reject(notFound());
    return localSeries.get(ref.series, async () => {
      const had = await seriesAt(ref);
      if (had !== null) return had;
      await bring(ref);
      const brought = await seriesAt(ref);
      if (brought === null) throw notFound();
      // Out of Suwayomi's library, which it would otherwise keep fetching from the site.
      await ask(OUT_OF_LIBRARY, { id: brought }, null);
      return brought;
    }, fresh);
  }

  /**
   * The number Suwayomi has a series by just now. Everything kept is kept by ids, never by these
   * numbers, and the one remembered is checked before it's used: a Suwayomi that starts afresh
   * (Azure's, ADR 0004) numbers its series again, and an old number may name another series.
   */
  async function currentSeriesOf(ref: SourceRef): Promise<number> {
    const remembered = await localSeriesOf(ref);
    if (await namesSeries(remembered, ref)) return remembered;
    return localSeriesOf(ref, true);
  }

  async function namesSeries(local: number, ref: SourceRef): Promise<boolean> {
    const r = await ask<{ mangas: { nodes: Array<{ url: string; sourceId: string }> } }>(SERIES_IS, { id: local }, null);
    const m = r.mangas.nodes[0];
    if (!m) return false;
    return m.url === ref.url && String(m.sourceId) === ref.source;
  }

  /** A source's own site, as Suwayomi has it; null when it can't say. */
  async function siteOf(source: string): Promise<string | null> {
    const r = await ask<{ sources: { nodes: Array<{ id: string; baseUrl: string | null }> } }>(SITES, {}, null);
    return r.sources.nodes.find((s) => String(s.id) === source)?.baseUrl ?? null;
  }

  /**
   * Series taken in one at a time, as Suwayomi restores one backup at a time. Never one whose
   * address leads off its source's site (address.ts): anyone can write an id.
   */
  async function bring(ref: SourceRef): Promise<void> {
    const site = namesSite(ref.url) ? await siteOf(ref.source) : null;
    if (!staysOnSite(ref.url, site)) throw notFound();
    const run = bringing.then(() => restore(ref));
    bringing = run.catch(() => {});
    return run;
  }

  /**
   * A series taken in by its source and address, as a backup of it alone (backupOf) restored: the
   * only way Suwayomi takes a series it didn't find itself. Its details come from the site when
   * it's first read.
   */
  async function restore(ref: SourceRef): Promise<void> {
    const form = new FormData();
    form.append('operations', JSON.stringify({ query: RESTORE, variables: { backup: null } }));
    form.append('map', JSON.stringify({ 0: ['variables.backup'] }));
    form.append('0', new Blob([backupOf(ref.source, ref.url)]), 'breader.tachibk');
    let id: string | null = null;
    try {
      const res = await fetchFn(`${base}/api/graphql`, { method: 'POST', headers: login, body: form, signal: AbortSignal.timeout(30_000) });
      const body = (await res.json()) as Reply<{ restoreBackup: { id: string } }>;
      if (body.data) id = body.data.restoreBackup.id;
    } catch (err) {
      log.warn({ err }, 'Suwayomi didn’t take a series in');
    }
    if (!id) throw unreachable();
    // It's done in a moment: asked every half a second, for half a minute at most.
    for (let i = 0; i < 60; i++) {
      const r = await ask<{ restoreStatus: { state: string } | null }>(RESTORED, { id }, null);
      const state = r.restoreStatus?.state;
      if (state === 'SUCCESS') return;
      if (state === 'FAILURE') throw notFound();
      await new Promise((done) => setTimeout(done, 500));
    }
    throw unreachable();
  }

  /**
   * The number Suwayomi has a chapter by just now, asked each time as it costs nothing of the site:
   * its series' chapters are fetched from there first when it hasn't it.
   */
  async function currentChapterOf(ref: SourceRef): Promise<number> {
    const had = await chapterHad(ref);
    if (had !== null) return had;
    await listAgain(ref);
    const listed = await chapterHad(ref);
    if (listed === null) throw notFound();
    return listed;
  }

  async function chapterHad(ref: SourceRef): Promise<number | null> {
    return chapterAt(await currentSeriesOf(ref), await addressNow(ref));
  }

  /** The address a chapter has on its site now: another than its id's when the site has moved it (movedIn). */
  async function addressNow(ref: SourceRef): Promise<string> {
    if (ref.chapter === null) throw notFound();
    const moved = await movedOf(ref.series);
    return moved.get(ref.chapter) ?? ref.chapter;
  }

  const movedKey = (series: string) => `manga:v1:sw-moved:${series}`;

  /** A series' chapters its site has moved, each old address with its new one. */
  async function movedOf(series: string): Promise<Map<string, string>> {
    const kept = await movedStore.get(movedKey(series));
    if (!Array.isArray(kept)) return new Map();
    return new Map(kept as Array<[string, string]>);
  }

  /**
   * Keeps what a series' site has moved since its chapters were `had`, those moved before following
   * on, and says all that's moved. Written again each time, so it's kept as long as the list is made.
   */
  async function keepMoved(series: string, kept: MangaChapter[], had: Known[], list: MangaChapter[], now: Known[]): Promise<Map<string, string>> {
    const moved = await movedOf(series);
    const before = new Set(had.map((c) => c.url));
    // One Suwayomi let go of already, before where it went was known (or that was lost): the list kept says.
    for (const [old, to] of movedIn(kept.map(knownOf), list.map(knownOf))) {
      const last = moved.get(old) ?? old;
      if (!before.has(last)) moved.set(old, to);
    }
    const since = new Map(movedIn(had, now));
    for (const [old, to] of moved) moved.set(old, since.get(to) ?? to);
    for (const [old, to] of since) moved.set(old, to);
    // An old address the site gives another chapter is that one's now.
    for (const c of now) {
      if (moved.get(c.url) !== c.url) moved.delete(c.url);
    }
    if (moved.size > 0) await movedStore.set(movedKey(series), [...moved], MOVED_KEPT);
    return moved;
  }

  /** A series' chapters fetched from its site again, unless they just were. */
  async function listAgain(ref: SourceRef): Promise<void> {
    if (justListed(ref.series)) return;
    chapterLists.set(ref.series, await fetchChapters(ref));
  }

  /** A series' chapters, fetched from its site once for however many want them at once. */
  function fetchChapters(ref: SourceRef): Promise<MangaChapter[]> {
    const going = listing.get(ref.series);
    if (going) return going;
    const fetching = askChapters(ref).finally(() => listing.delete(ref.series));
    listing.set(ref.series, fetching);
    return fetching;
  }

  /** Suwayomi drops the chapters its site no longer lists, so those it had are read first, to tell which only moved. */
  async function askChapters(ref: SourceRef): Promise<MangaChapter[]> {
    const series = await currentSeriesOf(ref);
    const had = await ask<{ chapters: { nodes: Known[] } }>(CHAPTERS_HAD, { series }, null);
    const kept = (await chapterLists.peek(ref.series)) ?? [];
    const r = await ask<{ fetchChapters: { chapters: RawChapter[] } }>(CHAPTERS, { id: series }, ref.source);
    const now = r.fetchChapters.chapters;
    const list = unbatched(now).sort(byNumber).map((c) => chapterOf(c, ref.series));
    const moved = await keepMoved(ref.series, kept, had.chapters.nodes, list, now);
    noteListed(ref.series);
    return byFirstIds(list, moved, ref.series);
  }

  /**
   * A series' chapters, each that moved by the first id it had: downloads, pages kept, panels and
   * votes go by it. It reads by any of its ids (addressNow).
   */
  function byFirstIds(list: MangaChapter[], moved: Map<string, string>, series: string): MangaChapter[] {
    const firsts = new Map<string, string>();
    for (const [old, to] of moved) {
      const id = chapterId(series, to);
      if (!firsts.has(id)) firsts.set(id, chapterId(series, old));
    }
    return list.map((c) => ({ ...c, id: firsts.get(c.id) ?? c.id }));
  }

  async function chapterAt(series: number, url: string): Promise<number | null> {
    const r = await ask<{ chapters: { nodes: Array<{ id: number }> } }>(CHAPTER_AT, { series, url }, null);
    const first = r.chapters.nodes[0];
    if (!first) return null;
    return first.id;
  }

  /** A series as its source tells it, kept a while. */
  function rawSeries(ref: SourceRef): Promise<RawSeries> {
    return seriesMemo.get(ref.series, async () => {
      const local = await currentSeriesOf(ref);
      const r = await ask<{ fetchManga: { manga: RawSeries } }>(SERIES, { id: local }, ref.source);
      return r.fetchManga.manga;
    });
  }

  /** A series that can be shown at all, by what its id names. */
  async function allowed(ref: SourceRef): Promise<RawSeries> {
    const m = await rawSeries(ref);
    if (neverGenre(m.genre)) throw notFound();
    return m;
  }

  /** A chapter's series, when it can be shown at all. */
  async function allowedChapter(id: string): Promise<SourceRef> {
    const ref = refOf(id);
    if (ref.chapter === null) throw notFound();
    await allowed(ref);
    return ref;
  }

  async function chapterList(ref: SourceRef): Promise<MangaChapter[]> {
    const list = await chapterLists.get(ref.series, () => fetchChapters(ref));
    // Out of the keeping, so lists kept before are cleaned too.
    return tidy(list);
  }

  /** Every chapter of the series can be read here, by its source's own list. Kept a day. */
  function readable(ref: SourceRef, m: RawSeries): Promise<boolean> {
    return verdicts.get(ref.series, async () => {
      const list = await chapterList(ref);
      if (list.length === 0) return false;
      return caughtUp(cardOf(m, ref.source).status, 0, firstMissing(list), highest(list));
    });
  }

  /** A chapter's pages, by its id. fresh: asked of the site again, whatever's kept. */
  function pageList(chapterId: string, fresh = false): Promise<string[]> {
    const make = async () => {
      const ref = refOf(chapterId);
      const tried = await addressNow(ref);
      try {
        return await askPages(chapterId);
      } catch (e) {
        if (!(e instanceof OldAddress)) throw e;
        // Its site has moved it: the series' chapters fetched again say where, or that it's gone.
        await listAgain(ref);
        if ((await addressNow(ref)) === tried) throw e;
        return askPages(chapterId);
      }
    };
    return pageLists.get(chapterId, make, fresh);
  }

  async function askPages(id: string): Promise<string[]> {
    const ref = refOf(id);
    const chapter = await currentChapterOf(ref);
    const r = await ask<{ fetchChapterPages: { pages: string[] } }>(PAGES, { id: chapter }, ref.source);
    noteListed(id);
    return r.fetchChapterPages.pages.filter((p) => PAGE_PATH.test(p));
  }

  /**
   * A chapter's pages, asked again when those kept name its series by a number Suwayomi has since
   * given another (currentSeriesOf).
   */
  async function currentPages(ref: SourceRef, chapterId: string): Promise<string[]> {
    const paths = await pageList(chapterId);
    const series = await currentSeriesOf(ref);
    if (paths.every((p) => p.startsWith(`/api/v1/manga/${series}/`))) return paths;
    return pageList(chapterId, true);
  }

  /** A page of one of a source's lists, or of its results for a search, kept a while. */
  function listPage(source: RawSource, type: List | 'SEARCH', page: number, q = ''): Promise<SearchPage> {
    const key = [source.id, type, page, q].join(':');
    return searches.get(key, async () => {
      const input: Record<string, unknown> = { source: source.id, type, page };
      if (q) input.query = q;
      const r = await ask<{ fetchSourceManga: SearchPage }>(SEARCH, { input }, source.id);
      return r.fetchSourceManga;
    });
  }

  function searchPage(source: RawSource, w: Wanted, page: number): Promise<SearchPage> {
    if (w.q) return listPage(source, 'SEARCH', page, w.q);
    return listPage(source, listOf(source, w), page);
  }

  /** A series a search found, when it's one to show. */
  async function foundOf(x: Listed, source: RawSource, w: Wanted): Promise<Found | null> {
    const ref = seriesRef(source.id, x.url);
    localSeries.set(ref.series, x.id);
    const m = await rawSeries(ref);
    if (neverGenre(m.genre)) return null;
    const card = cardOf(m, source.id);
    if (!wants(card, [card.title], w)) return null;
    const ok = await readable(ref, m);
    if (!ok) return null;
    return { item: { kind: 'source', source: source.name, card: inItsLang(card, source) }, names: [card.title], people: people(m) };
  }

  /** A series a source lists, when it can be shown at all, whoever asks. */
  async function shelved(x: Listed, source: string): Promise<Shelved | null> {
    const ref = seriesRef(source, x.url);
    localSeries.set(ref.series, x.id);
    const m = await rawSeries(ref);
    if (neverGenre(m.genre)) return null;
    if (!(await readable(ref, m))) return null;
    return { card: cardOf(m, source), names: [titleOf(m)], people: people(m) };
  }

  async function shelfOf(source: string, list: List): Promise<Shelf | null> {
    const key = `${source}:${list}`;
    const had = shelves.get(key);
    if (had) return had;
    const kept = await shelfMemo.peek(key);
    if (!kept) return null;
    shelves.set(key, kept);
    return kept;
  }

  function putShelf(source: string, list: List, shelf: Shelf) {
    const key = `${source}:${list}`;
    shelves.set(key, shelf);
    shelfMemo.set(key, shelf);
  }

  /**
   * A source's list on its shelf, page by page down to SHELF series, each checked as a search would.
   * The first time, each page shows as soon as it's checked. Its first page not coming, the shelf
   * it had stays; a later one not coming, it ends there.
   */
  async function shelve(source: RawSource, list: List): Promise<Shelved[]> {
    const had = await shelfOf(source.id, list);
    const items: Shelved[] = [];
    const seen = new Set<number>();
    let looked = 0;
    let more: number | null = 1;
    while (more !== null && looked < SHELF) {
      const page: number = more;
      let listed: SearchPage;
      try {
        listed = await listPage(source, list, page);
      } catch (err) {
        if (page === 1) throw err;
        break;
      }
      looked += listed.mangas.length;
      const fresh = listed.mangas.filter((x) => !seen.has(x.id));
      for (const x of fresh) seen.add(x.id);
      // One that can't be checked now is left off until next time.
      const each = await inTurn(fresh, SHELVING, (x) => shelved(x, source.id).catch(() => null));
      for (const s of each) {
        if (s) items.push(s);
      }
      more = null;
      if (listed.hasNextPage && listed.mangas.length > 0) more = page + 1;
      if (!had && items.length > 0) putShelf(source.id, list, { items: [...items], more });
    }
    if (items.length > 0) putShelf(source.id, list, { items, more });
    return items;
  }

  /** A source's lists shelved, then the covers on them kept on disk, one at a time, as pages read come first. */
  async function shelveSource(source: RawSource) {
    const lists: List[] = ['POPULAR'];
    if (source.supportsLatest) lists.push('LATEST');
    const covers = new Set<string>();
    for (const list of lists) {
      try {
        for (const s of await shelve(source, list)) covers.add(s.card.id);
      } catch (err) {
        log.warn({ err, source: source.name, list }, 'a source’s list couldn’t be shelved');
      }
    }
    for (const id of covers) {
      if (await opts.covers.has(id)) continue;
      try {
        await coverOf(id, 512);
      } catch {
        // Fetched when a reader's Browse asks for it instead.
      }
    }
  }

  /**
   * Up to SHELF_LOT of a shelf's series a search wants, from the n-th on. Past the shelf, the list
   * carries on from the site, while it's quick enough to ask.
   */
  function shelfLot(source: RawSource, shelf: Shelf, w: Wanted, from: number): Lot {
    const found: Found[] = [];
    let i = from;
    while (i < shelf.items.length && found.length < SHELF_LOT) {
      const s = shelf.items[i];
      i += 1;
      if (!wants(s.card, s.names, w)) continue;
      found.push({ item: { kind: 'source', source: source.name, card: inItsLang(s.card, source) }, names: s.names, people: s.people ?? [] });
    }
    let next: string | null = null;
    if (i < shelf.items.length) next = `s${i}`;
    else if (shelf.more !== null && speeds.quick(source.id, within)) next = String(shelf.more);
    return { found, next };
  }

  /** The extension a source is from; '' when Suwayomi didn't say. */
  function pkgOf(source: RawSource): string {
    return source.extension?.pkgName ?? '';
  }

  /** A source may be asked: every one without a gate, else the core the reader has on and their own. */
  function mayAsk(source: RawSource, gate: SourceGate | undefined): boolean {
    if (!gate) return true;
    const pkg = pkgOf(source);
    if (gate.readerOnly.has(pkg)) return gate.own.has(pkg);
    return !gate.off.has(pkg);
  }

  /** The sources a browse asks: those quick enough, or when not one is, the quickest. */
  function browsed(all: RawSource[]): RawSource[] {
    const quick = all.filter((s) => speeds.quick(s.id, within));
    if (quick.length > 0) return quick;
    if (all.length === 0) return [];
    let best = all[0];
    let bestMs = speeds.lotTime(best.id) ?? 0;
    for (const s of all) {
      const ms = speeds.lotTime(s.id) ?? 0;
      if (ms < bestMs) {
        best = s;
        bestMs = ms;
      }
    }
    return [best];
  }

  /** Says in the log when a source is left out of browsing, or comes back. */
  function sayIfChanged(source: RawSource) {
    const quick = speeds.quick(source.id, within);
    const was = browsing.get(source.id) ?? true;
    browsing.set(source.id, quick);
    if (quick === was) return;
    const seconds = Math.round((speeds.lotTime(source.id) ?? 0) / 1000);
    if (quick) log.info({ source: source.name, seconds }, 'a source is quick enough to browse again');
    else log.info({ source: source.name, seconds }, 'a source is left out of browsing, as a lot it hasn’t seen takes it too long');
  }

  /**
   * A search's next lot from a source. Browsing, from its shelf, where s40 is past its first 40;
   * otherwise from its site, timed by the calls it made of it.
   */
  async function lot(source: RawSource, w: Wanted, at: string): Promise<Lot> {
    if (!w.q && !w.names && (at === '0' || at.startsWith('s'))) {
      const shelf = await shelfOf(source.id, listOf(source, w));
      let from = 0;
      if (at.startsWith('s')) from = Number(at.slice(1));
      if (shelf) return shelfLot(source, shelf, w, from);
      // Its shelf is gone: the list from its start.
      at = '0';
    }
    const made = { calls: 0 };
    const started = Date.now();
    const answer = await tally.run(made, () => lotFrom(source, w, at));
    speeds.took(source.id, Date.now() - started, made.calls);
    sayIfChanged(source);
    return answer;
  }

  /**
   * Up to ten of a source's results, from where the search had got to (3.10 is page 3, its first
   * ten already looked at). Its pages count from 1.
   */
  async function lotFrom(source: RawSource, w: Wanted, at: string): Promise<Lot> {
    let page = Number(at);
    let seen = 0;
    const dot = at.indexOf('.');
    if (dot !== -1) {
      page = Number(at.slice(0, dot));
      seen = Number(at.slice(dot + 1));
    }
    if (page < 1) page = 1;
    const listed = await searchPage(source, w, page);
    const some = listed.mangas.slice(seen, seen + MANGA_PAGE);
    // Looking for one series' copies, only those of its name are checked.
    const named = some.filter((x) => wantedName([titleOf(x)], w));
    let failed: unknown = null;
    const each = await Promise.all(
      named.map((x) =>
        foundOf(x, source, w).catch((e) => {
          failed = e;
          return null;
        }),
      ),
    );
    const found: Found[] = [];
    for (const f of each) {
      if (f) found.push(f);
    }
    // Nothing found, and some couldn't be checked: that, not an empty lot.
    if (found.length === 0 && failed) throw failed;
    const looked = seen + some.length;
    let next: string | null = null;
    if (!worthGoingOn(listed.mangas, w)) return { found, next };
    if (looked < listed.mangas.length) next = `${page}.${looked}`;
    else if (listed.hasNextPage && listed.mangas.length > 0) next = String(page + 1);
    return { found, next };
  }

  /** A picture Suwayomi serves: a page, or a cover. */
  async function picture(path: string): Promise<Picture> {
    try {
      return await images.run(async () => {
        let data: Uint8Array | null = null;
        try {
          // Suwayomi may fetch it from the site first.
          const res = await fetchFn(`${base}${path}`, { headers: login, signal: AbortSignal.timeout(60_000) });
          if (res.ok) data = new Uint8Array(await res.arrayBuffer());
        } catch (err) {
          log.warn({ err }, 'Suwayomi didn’t send a picture');
          if (!tooSlow(err)) throw engineAway();
        }
        if (!data) throw unreachable();
        const type = pictureType(data);
        if (!type) throw unreachable();
        return { data, type };
      });
    } catch (e) {
      if (e instanceof Busy) throw busy();
      throw e;
    }
  }

  /** A page from the site, watched for its copy going down (down.ts). */
  function watched(chapterId: string, n: number, fetch: () => Promise<Picture>): Promise<Picture> {
    if (!opts.down) return fetch();
    return opts.down.fetching(chapterId, n, async () => {
      try {
        return await fetch();
      } catch (e) {
        throw await blamed(e);
      }
    });
  }

  async function coverOf(id: string, width: CoverWidth, early?: number): Promise<Cover> {
    const ref = refOf(id);
    await allowed(ref);
    return opts.covers.get(id, id, width, async () => picture(`/api/v1/manga/${await currentSeriesOf(ref)}/thumbnail`), early);
  }

  return {
    async places(w, gate) {
      let asked: RawSource[] = [];
      const langs = langsIn(w.lang);
      for (const s of await sourcesFor(gate)) {
        if (langs.length > 0 && !langs.includes(mangaLang(s.lang))) continue;
        if (!mayAsk(s, gate)) continue;
        asked.push(s);
      }
      // Browsing, every source with a shelf, and of the rest only those quick enough (or the
      // quickest, when there's no shelf at all). A search by name asks every one.
      if (!w.q) {
        const withShelf: RawSource[] = [];
        const rest: RawSource[] = [];
        for (const s of asked) {
          if (await shelfOf(s.id, listOf(s, w))) withShelf.push(s);
          else rest.push(s);
        }
        let live = rest.filter((s) => speeds.quick(s.id, within));
        if (withShelf.length === 0) live = browsed(rest);
        asked = [...withShelf, ...live];
      }
      const out: Place[] = [];
      for (const s of asked) {
        const place: Place = { key: `sw${s.id}`, name: s.name, lot: (at) => lot(s, w, at) };
        if (gate && gate.readerOnly.has(pkgOf(s))) place.own = true;
        out.push(place);
      }
      return out;
    },

    async warm(gate) {
      if (warming) return;
      warming = true;
      try {
        const english = (await sources()).filter((s) => s.lang.toLowerCase() === 'en' && mayAsk(s, gate));
        // Brought up to date and waited for in turn, not all at once behind what's kept.
        await freshly(() => Promise.all(english.map((s) => shelveSource(s))));
      } catch (err) {
        log.warn({ err }, 'shelving the sources’ lists stopped');
      } finally {
        warming = false;
      }
    },

    async mayAskFor(id, gate) {
      const m = SOURCE_REF.exec(id);
      if (!m) return false;
      const source = (await sources()).find((s) => s.id === m[1]);
      if (!source) return false;
      return mayAsk(source, gate);
    },

    async series(id, adult) {
      const ref = refOf(id);
      const m = await allowed(ref);
      const card = cardOf(m, ref.source);
      if (card.adult && !adult) throw adultOnly();
      let source = 'Suwayomi';
      if (m.source) source = m.source.name;
      const from = (await sources()).find((s) => s.id === ref.source);
      const inLang = from ? inItsLang(card, from) : card;
      return { ...inLang, source, authors: people(m), description: plain(m.description ?? ''), genres: m.genre, link: web(m.realUrl) };
    },

    async said(id) {
      return saidOf(await allowed(refOf(id)));
    },

    async chapters(id) {
      const ref = refOf(id);
      await allowed(ref);
      return { lang: await langOf(ref.source), chapters: await chapterList(ref) };
    },

    async pages(chapterId) {
      const ref = await allowedChapter(chapterId);
      return (await currentPages(ref, chapterId)).length;
    },

    async page(chapterId, n, quiet = false) {
      const ref = await allowedChapter(chapterId);
      return opts.disk.keep(`sw-page:${chapterId}:${n}`, () => watched(chapterId, n, async () => {
        if (opts.pooled) {
          const kept = await opts.pooled(chapterId, n);
          if (kept) return kept;
        }
        const paths = await currentPages(ref, chapterId);
        try {
          if (n >= paths.length) throw noPage();
          return await picture(paths[n]);
        } catch (e) {
          if (e instanceof ApiError && e.code === 'manga_busy') throw e;
          // Its pages listed just now: asking again finds the same, so the site is down, said at once.
          if (justListed(chapterId)) throw e;
          // Its pages kept from a while ago, the site may have moved them since: asked again, once.
          const fresh = await pageList(chapterId, true);
          // Those are the ones kept for good when it's gone from its site: then it's not there, not down.
          await currentChapterOf(ref);
          if (n >= fresh.length) throw noPage();
          return picture(fresh[n]);
        }
      }), quiet);
    },

    cover: coverOf,
  };
}
