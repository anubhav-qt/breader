import { knownKind, MANGA_KINDS, type AniListAbout, type AniListKept, type AniListPage, type AniListSort, type MangaChapters, type MangaCopies, type MangaFound, type MangaKind, type MangaSearchEvent, type MangaSearchResult, type MangaSeries, type MangaSort, type MangaState, type SavedPlaces, type MalCards, type SavedName, type SavedPage, type SourceSeries, type Tracker, type TrackerList } from '@breader/shared/manga';
import { api, ApiError, mangaUrl, OfflineError } from './api';
import { cloudChapters, cloudPage, cloudPages } from './cloud';
import { keptLangsNow, langAsk, pickedLangs } from './mangaLangs';
import { readLocal, writeLocal } from './store';

/*
 * Manga, through Breader's own server (server routes/manga.ts): MangaDex lets only its own site
 * fetch its pages in a browser, and Breader's Suwayomi isn't open to readers. The laptop has both;
 * the fallback, asked when the laptop is away, has MangaDex alone (lib/api.ts).
 */

const OFF = 'Breader’s computer can’t be reached right now. Offline chapters still open.';

/** The server couldn't be reached, or couldn't reach the site, rather than saying no. */
function away(e: unknown): boolean {
  if (e instanceof OfflineError) return true;
  return e instanceof ApiError && e.status >= 500;
}

async function ask<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ApiError && e.code === 'laptop_off') throw new ApiError(503, 'laptop_off', OFF);
    throw e;
  }
}

export interface MangaSearch {
  q?: string;
  lang?: string;
  sort?: MangaSort;
  adult?: boolean;
  /** 18+ series and nothing else. */
  adultOnly?: boolean;
  /** Doujinshi and anthologies too, which stay out unless asked for. */
  doujinshi?: boolean;
  /** Only these kinds; every kind when left out. */
  kinds?: MangaKind[];
  /** Only series going by one of these names (seriesName keys): a page looking for a series' other copies. */
  names?: string[];
  /** Where the search carries on, as the last answer said. */
  next?: string;
  /** The library's own sources to ask too (features/manga/sources.ts); the core alone without. */
  ext?: string[];
  /** Breader's Default Sources the library turned off. */
  off?: string[];
}

/** The kinds as a search asks for them, or nothing when it's every kind. */
function kindsOf(kinds: MangaKind[] | undefined): string | undefined {
  if (!kinds) return undefined;
  if (kinds.length === MANGA_KINDS.length) return undefined;
  return kinds.join(',');
}

const query = (q: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

const searchPath = (s: MangaSearch, stream = false) =>
  `/v1/manga/search${query({ q: s.q?.trim(), lang: s.lang, sort: s.sort, adult: s.adult ? 1 : undefined, adultOnly: s.adultOnly ? 1 : undefined, doujinshi: s.doujinshi ? 1 : undefined, kinds: kindsOf(s.kinds), names: s.names?.join(','), ext: s.ext?.join(','), off: s.off?.join(','), next: s.next, stream: stream ? 1 : undefined })}`;

/** A streamed search's events, as the server sends them (routes/manga.ts). */
async function* eventsOf(res: Response): AsyncGenerator<MangaSearchEvent> {
  const reader = res.body!.getReader();
  const text = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += text.decode(value, { stream: true });
    for (let end = buf.indexOf('\n\n'); end >= 0; end = buf.indexOf('\n\n')) {
      const event = buf.slice(0, end);
      buf = buf.slice(end + 2);
      const data = event.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
      if (data) yield JSON.parse(data) as MangaSearchEvent;
    }
  }
}

/** The reader's sources, as a search sends them, and their 18+: only places a search of theirs would ask. */
export interface PlacesPicks {
  ext?: string[];
  off?: string[];
  adult: boolean;
}

/** Where the walk found a series, as kept: a quick answer, so it waits 10 s at most. */
async function placesAt(path: string, picks: PlacesPicks): Promise<SavedPlaces | null> {
  let adult: number | undefined = undefined;
  if (picks.adult) adult = 1;
  const url = `${path}${query({ adult, ext: picks.ext?.join(','), off: picks.off?.join(',') })}`;
  const answer = await api.manga.get<{ saved: SavedPlaces | null }>(url, 10_000);
  return answer.saved;
}

/** A MangaDex cover's path on the server, at one of its two sizes. */
const coverPath = (id: string, file: string, size: 256 | 512) => `/v1/manga/cover/${id}/${encodeURIComponent(file)}?size=${size}`;

/** A streamed search's last word as the lot it is. */
function lotOf(e: Extract<MangaSearchEvent, { kind: 'lot' }>): MangaSearchResult {
  return { items: e.items, next: e.next, short: e.short, closest: e.closest };
}

export const mangadex = {
  state: () => ask(() => api.manga.get<MangaState>('/v1/manga')),
  search: (s: MangaSearch) => ask(() => api.manga.get<MangaSearchResult>(searchPath(s), 20_000)),
  /** The same lot, with what's found so far given to onSome each time a place brings something. */
  async searchAsItComes(s: MangaSearch, onSome: (items: MangaFound[]) => void): Promise<MangaSearchResult> {
    const res = await ask(() => api.manga.raw(searchPath(s, true), undefined, 20_000));
    // A server from before streaming answers with the whole lot at once.
    if (!res.body || !res.headers.get('content-type')?.includes('text/event-stream')) return res.json() as Promise<MangaSearchResult>;
    for await (const e of eventsOf(res)) {
      if (e.kind === 'some') onSome(e.items);
      else if (e.kind === 'lot') return lotOf(e);
      else throw new ApiError(e.status, e.code, e.message);
    }
    throw new ApiError(503, 'manga_cut', 'The search was cut off. Try again.');
  },
  series: (id: string, adult: boolean) => ask(() => api.manga.get<MangaSeries>(`/v1/manga/series/${id}${adult ? '?adult=1' : ''}`, 20_000)),
  /** Every chapter in a language. A long series is several calls to MangaDex, so it can take a while. */
  chapters: (id: string, lang: string) => ask(() => api.manga.get<MangaChapters>(`/v1/manga/series/${id}/chapters?lang=${lang}`, 60_000)),
  /** Its copies in a language, each group's pages measured: a few pages fetched the first time. */
  copies: (id: string, lang: string) => ask(() => api.manga.get<MangaCopies>(`/v1/manga/series/${id}/copies?lang=${lang}`, 90_000)),
  /** Everywhere the walk found it and each place's copies, null when it hasn't: kept, so it answers at once. */
  places: (id: string, picks: PlacesPicks) => ask(() => placesAt(`/v1/manga/series/${id}/places`, picks)),
  /** A page's picture, from R2 when it's there (lib/cloud.ts); the data saver's copy is smaller, and the server's alone. */
  async page(chapterId: string, n: number, saver: boolean): Promise<Blob> {
    if (!saver) {
      const kept = await cloudPage(chapterId, n);
      if (kept) return kept;
    }
    let path = `/v1/manga/chapter/${chapterId}/${n}`;
    if (saver) path += '?saver=1';
    return (await ask(() => api.manga.raw(path, undefined, 45_000))).blob();
  },
  coverUrl: (id: string, file: string, size: 256 | 512) => mangaUrl(coverPath(id, file, size)),
  /** A cover as a picture, from the next server when the first is away; undefined when none has it. */
  async cover(id: string, file: string, size: 256 | 512): Promise<Blob | undefined> {
    try {
      const res = await api.manga.raw(coverPath(id, file, size), undefined);
      return await res.blob();
    } catch {
      return undefined;
    }
  },
};

/** AniList, through the laptop (server manga/anilist.ts): Browse's lists, and what a series is related to and like. */
export const anilist = {
  list: (s: { sort: AniListSort; page: number; adult: boolean; adultOnly: boolean; kinds: MangaKind[] }) =>
    ask(() => api.manga.get<AniListPage>(`/v1/manga/anilist${query({ sort: s.sort, page: s.page, adult: s.adult ? 1 : undefined, adultOnly: s.adultOnly ? 1 : undefined, kinds: kindsOf(s.kinds) })}`, 20_000)),
  about: (id: number, adult: boolean) => ask(() => api.manga.get<AniListAbout>(`/v1/manga/anilist/${id}${adult ? '?adult=1' : ''}`, 20_000)),
  find: (title: string, adult: boolean) => ask(() => api.manga.get<{ about: AniListAbout | null }>(`/v1/manga/anilist/find${query({ title, adult: adult ? 1 : undefined })}`, 20_000)),
  coverUrl: (id: number, size: 256 | 512) => mangaUrl(`/v1/manga/anilist/cover/${id}?size=${size}`),
  /** Where it can be read: its copies on the sites, none when no site has it. Looking takes a site search or two the first time. */
  found: (id: number, lang: string, adult: boolean) =>
    ask(() => api.manga.get<{ found: MangaFound[] }>(`/v1/manga/anilist/${id}/found${query({ lang: lang || undefined, adult: adult ? 1 : undefined })}`, 60_000)).then((r) => r.found),
  /** The same for many at once (MOST_KEPT at most), as far as the server knows already: one it doesn't is left out. */
  foundKept: (ids: number[], lang: string, adult: boolean) =>
    ask(() => api.manga.get<AniListKept>(`/v1/manga/anilist/found${query({ ids: ids.join(','), lang: lang || undefined, adult: adult ? 1 : undefined })}`, 20_000)).then((r) => r.found),
  /** AniList's cards for MyAnimeList ids (MOST_MAL_IDS at most): one it doesn't know is left out. */
  malCards: (ids: number[]) => ask(() => api.manga.get<MalCards>(`/v1/manga/anilist/mal?ids=${ids.join(',')}`, 20_000)).then((r) => r.cards),
};

/** A reader's public manga list on AniList or MyAnimeList, by their user name: no login. */
export const lists = {
  read: (tracker: Tracker, user: string) => ask(() => api.manga.get<TrackerList>(`/v1/manga/lists/${tracker}/${encodeURIComponent(user)}`, 60_000)).then((r) => r.entries),
};

/** What the manga walk saved (server manga/shelf.ts): every series in it a site has, looked through first by a search. */
export const saved = {
  /** The closest to a search, FIND_STEP from skip on; only the one when its name is the very one searched for. */
  page: (s: { q: string; skip: number; lang: string; adult: boolean; adultOnly: boolean; kinds: MangaKind[] }) =>
    ask(() => api.manga.get<SavedPage>(`/v1/manga/saved${query({ q: s.q, skip: s.skip || undefined, lang: s.lang || undefined, adult: s.adult ? 1 : undefined, adultOnly: s.adultOnly ? 1 : undefined, kinds: kindsOf(s.kinds) })}`, 20_000)),
  /** Their names closest to what's typed, for the list under the search: asked as a reader types. */
  names: (s: { q: string; lang: string; adult: boolean; adultOnly: boolean; kinds: MangaKind[] }) =>
    ask(() => api.manga.get<{ items: SavedName[] }>(`/v1/manga/saved/names${query({ q: s.q, lang: s.lang || undefined, adult: s.adult ? 1 : undefined, adultOnly: s.adultOnly ? 1 : undefined, kinds: kindsOf(s.kinds) })}`, 5_000)).then((r) => r.items),
};

/**
 * A series on one of Breader's Suwayomi sources, by its id (sw:<source>:<address>), and its chapters
 * (their ids that and their own address) and its pages.
 */
export const sources = {
  series: (id: string, adult: boolean) => ask(() => api.manga.get<SourceSeries>(`/v1/manga/source/${id}${adult ? '?adult=1' : ''}`, 20_000)),
  /**
   * Every chapter. Suwayomi asks its source for them, so it can take a while. When the server can't
   * reach the site (MangaFire, while home is away), R2's copy of the list, if it has one.
   */
  async chapters(id: string): Promise<MangaChapters> {
    try {
      return await ask(() => api.manga.get<MangaChapters>(`/v1/manga/source/${id}/chapters`, 60_000));
    } catch (e) {
      if (!away(e)) throw e;
      const kept = await cloudChapters(id);
      if (kept) return kept;
      throw e;
    }
  },
  /** Its copies, each group's pages measured: a few pages fetched the first time. */
  copies: (id: string) => ask(() => api.manga.get<MangaCopies>(`/v1/manga/source/${id}/copies`, 90_000)),
  /** The copies whose pages stopped coming (server manga/down.ts), by their series' ids. */
  down: () => ask(() => api.manga.get<{ places: string[] }>('/v1/manga/down', 3_000)),
  /** Everywhere the walk found it and each place's copies, null when it hasn't. */
  places: (id: string, picks: PlacesPicks) => ask(() => placesAt(`/v1/manga/source/${id}/places`, picks)),
  /** How many pages a chapter has: R2's count when it holds it, or Suwayomi learns it from its source. */
  async pages(chapterId: string): Promise<number> {
    const kept = await cloudPages(chapterId);
    if (kept !== null) return kept;
    const r = await ask(() => api.manga.get<{ pages: number }>(`/v1/manga/source/chapter/${chapterId}`, 45_000));
    return r.pages;
  },
  /** Page n of a chapter (from 0), as a picture, from R2 when it's there. */
  async page(chapterId: string, n: number): Promise<Blob> {
    const kept = await cloudPage(chapterId, n);
    if (kept) return kept;
    const res = await ask(() => api.manga.raw(`/v1/manga/source/chapter/${chapterId}/${n}`, undefined, 45_000));
    return res.blob();
  },
  /** A cover's address on the server, from its path in a card (/v1/manga/source/<id>/cover). */
  coverUrl: (path: string) => mangaUrl(path),
  /** A cover as a picture, from the next server when the first is away; undefined when none has it. */
  async cover(path: string): Promise<Blob | undefined> {
    try {
      const res = await api.manga.raw(path, undefined);
      return await res.blob();
    } catch {
      return undefined;
    }
  },
};

/**
 * How this device looks for manga: in what language and order, which kinds, whether 18+ series (or
 * only they) show, and data saver.
 */
/** Browse's orders: the sites', and AniList's Trending. */
export type BrowseSort = MangaSort | 'trending';

export interface MangaPrefs {
  /** The languages picked (lib/mangaLangs.ts), a comma between, the one liked best first; empty for any. */
  lang: string;
  adult: boolean;
  /** With 18+ on, those series alone, not mixed in with the rest. */
  adultOnly: boolean;
  /** At least one, in MANGA_KINDS' order. */
  kinds: MangaKind[];
  /** Browse's order: Popular, Trending and Top rated are AniList's lists, Updated the sites'. */
  sort: BrowseSort;
  saver: boolean;
}

const PREFS = 'breader.mangadex.v1';
const DEFAULTS: Omit<MangaPrefs, 'lang'> = { adult: false, adultOnly: false, kinds: [...MANGA_KINDS], sort: 'popular', saver: false };

export function readMangaPrefs(): MangaPrefs {
  const prefs = { ...DEFAULTS, ...readLocal<Partial<MangaPrefs>>(PREFS, {}) };
  const lang = langAsk(pickedLangs(keptLangsNow()));
  // Kept before there were kinds, or by hand: only real ones, and every one when none is left.
  let kinds: MangaKind[] = [];
  if (Array.isArray(prefs.kinds)) kinds = MANGA_KINDS.filter((k) => prefs.kinds.includes(k));
  if (kinds.length === 0) kinds = [...MANGA_KINDS];
  // New is gone from Browse: kept on it, Browse opens on Updated, which lists the same series.
  let sort = prefs.sort;
  if (sort === 'new') sort = 'latest';
  return { ...prefs, lang, kinds, sort, adultOnly: prefs.adult && !!prefs.adultOnly };
}
/** Keeps them on this device, but for the languages, which are kept on their own. */
export function writeMangaPrefs(prefs: MangaPrefs) {
  const kept: Partial<MangaPrefs> = { ...prefs };
  delete kept.lang;
  writeLocal(PREFS, kept);
}

/** Languages by name, as MangaDex has them. */
const NAMES: Record<string, string> = {
  en: 'English',
  ja: 'Japanese',
  'ja-ro': 'Japanese (romaji)',
  ko: 'Korean',
  'ko-ro': 'Korean (romaji)',
  zh: 'Chinese (Simplified)',
  'zh-hk': 'Chinese (Traditional)',
  'zh-ro': 'Chinese (romaji)',
  es: 'Spanish',
  'es-la': 'Spanish (Latin America)',
  pt: 'Portuguese',
  'pt-br': 'Portuguese (Brazil)',
  fr: 'French',
  de: 'German',
  it: 'Italian',
  ru: 'Russian',
  uk: 'Ukrainian',
  pl: 'Polish',
  tr: 'Turkish',
  ar: 'Arabic',
  fa: 'Persian',
  he: 'Hebrew',
  hi: 'Hindi',
  bn: 'Bengali',
  ta: 'Tamil',
  th: 'Thai',
  vi: 'Vietnamese',
  id: 'Indonesian',
  ms: 'Malay',
  tl: 'Filipino',
  my: 'Burmese',
  mn: 'Mongolian',
  kk: 'Kazakh',
  nl: 'Dutch',
  sv: 'Swedish',
  da: 'Danish',
  no: 'Norwegian',
  fi: 'Finnish',
  cs: 'Czech',
  sk: 'Slovak',
  hu: 'Hungarian',
  ro: 'Romanian',
  bg: 'Bulgarian',
  sr: 'Serbian',
  hr: 'Croatian',
  lt: 'Lithuanian',
  lv: 'Latvian',
  et: 'Estonian',
  el: 'Greek',
  ca: 'Catalan',
  eo: 'Esperanto',
  la: 'Latin',
  ne: 'Nepali',
  az: 'Azerbaijani',
  ka: 'Georgian',
  be: 'Belarusian',
};

export const langName = (code: string) => NAMES[code] ?? code.toUpperCase();
/** Every language a search can ask for, English first. */
export const LANGS = Object.keys(NAMES).filter((l) => !l.endsWith('-ro'));

/** Languages in the order to offer them: English, this device's own, then by name. */
export function byLang(langs: string[], own = 'en'): string[] {
  const rank = (l: string) => (l === 'en' ? 0 : l === own ? 1 : 2);
  return [...new Set(langs)].sort((a, b) => rank(a) - rank(b) || langName(a).localeCompare(langName(b)));
}

/** MangaDex's genre tags as Breader's genres, for a series added to My manga. */
const GENRE_OF: Record<string, string> = {
  fantasy: 'fantasy',
  'sci-fi': 'scifi',
  mystery: 'mystery',
  crime: 'crime',
  thriller: 'thriller',
  horror: 'horror',
  romance: 'romance',
  historical: 'historical',
  adventure: 'adventure',
  comedy: 'humour',
  philosophical: 'philosophy',
};
export const genreOf = (tags: Array<{ name: string }>) =>
  [...new Set(tags.map((t) => GENRE_OF[t.name.toLowerCase()]).filter(Boolean))].join(',');

export const STATUS_NAME: Record<string, string> = { ongoing: 'Ongoing', completed: 'Completed', hiatus: 'On hiatus', cancelled: 'Cancelled' };
export const RATING_NAME: Record<string, string> = { safe: 'All ages', suggestive: 'Suggestive', erotica: '18+', pornographic: '18+ explicit' };
const KIND_NAME: Record<MangaKind, string> = { manga: 'Manga', manhwa: 'Manhwa', manhua: 'Manhua', comics: 'Comic' };

/** One series' kind, under its title; none for one of no known kind (a comic counts as one). */
export function kindName(kind: MangaKind | null | undefined): string | null {
  const known = knownKind(kind);
  if (known === null) return null;
  return KIND_NAME[known];
}
