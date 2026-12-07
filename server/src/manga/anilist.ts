import { MANGA_KINDS, MOST_MAL_IDS, type AniCard, type ListEntry, type ListStatus, type AniListAbout, type AniListPage, type AniListSort, type AniRelated, type AniRelation, type MangaCard, type MangaKind } from '@breader/shared';
import { both, Memo, MemoryStore, type Store } from '../lib/cache.ts';
import { ApiError } from '../lib/errors.ts';
import { log } from '../log.ts';
import type { Cover, Covers, CoverWidth } from './covers.ts';
import { Names, type NamesAsk } from './names.ts';
import { pictureType, type Picture } from './disk.ts';
import { USER_AGENT } from './mangadex.ts';
import { Pace } from './pace.ts';

/*
 * AniList (docs.anilist.co), as its terms ask: free below $150 a month of revenue, no hoarding, and
 * its rate limit kept to (30 calls a minute while it's degraded, 90 otherwise). It gives Browse its
 * Popular, Trending and Top rated lists, and a series' page what came before and after it and what
 * readers say is like it. Every answer is kept a while (in Redis when there's one), its covers on
 * disk as the sites' are (covers.ts), so the laptop asks AniList little. Series tagged lolicon or
 * shotacon are never shown, as on MangaDex.
 */

const API = 'https://graphql.anilist.co';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Cards a list page holds. */
const PER_PAGE = 30;
/** A series' place among the names known (names.ts): Popular's order first, then the other lists'. */
const OTHER_LISTS = 3000;
/** AniList's best matches a search shows: past these its matches are seldom what was meant. */
const SEARCH_MATCHES = 10;
/** Similar series a page shows at most. */
const MOST_SIMILAR = 12;
const NEVER_TAGS = new Set(['lolicon', 'shotacon']);
/** Where AniList's covers are, so the laptop fetches nothing else for one. */
const COVER_HOSTS = /(^|\.)(anilist\.co|anili\.st)$/;

const SORT: Record<AniListSort, string> = { popular: 'POPULARITY_DESC', trending: 'TRENDING_DESC', rated: 'SCORE_DESC' };
const COUNTRY: Record<string, MangaKind> = { JP: 'manga', KR: 'manhwa', CN: 'manhua', TW: 'manhua', HK: 'manhua' };
/** The one country a kind is asked for by, when it's the only kind wanted. */
const COUNTRY_OF: Partial<Record<MangaKind, string>> = { manga: 'JP', manhwa: 'KR', manhua: 'CN' };
const FORMAT: Record<string, string> = { MANGA: 'Manga', ONE_SHOT: 'One shot', NOVEL: 'Novel' };
const STATUS: Record<string, MangaCard['status']> = { RELEASING: 'ongoing', FINISHED: 'completed', HIATUS: 'hiatus', CANCELLED: 'cancelled' };
const RELATION: Record<string, AniRelation> = {
  PREQUEL: 'prequel',
  SEQUEL: 'sequel',
  PARENT: 'parent',
  SIDE_STORY: 'side_story',
  SPIN_OFF: 'spin_off',
  ALTERNATIVE: 'alternative',
  CHARACTER: 'character',
  SUMMARY: 'summary',
  OTHER: 'other',
  COMPILATION: 'other',
  CONTAINS: 'other',
};
/** Related series in this order: what comes before and after first. */
const RELATION_ORDER: AniRelation[] = ['prequel', 'sequel', 'parent', 'side_story', 'spin_off', 'alternative', 'character', 'summary', 'other'];

const CARD = `fragment card on Media {
  id type format status countryOfOrigin isAdult
  title { romaji english native }
  synonyms
  coverImage { extraLarge large }
  startDate { year }
  tags { name }
}`;
const LIST = `query ($page: Int, $sort: [MediaSort], $adult: Boolean, $country: CountryCode) {
  Page(page: $page, perPage: ${PER_PAGE}) {
    pageInfo { hasNextPage }
    media(type: MANGA, sort: $sort, isAdult: $adult, countryOfOrigin: $country, format_not_in: [NOVEL]) { ...card }
  }
}
${CARD}`;
const SEARCH = `query ($search: String, $adult: Boolean, $country: CountryCode) {
  Page(page: 1, perPage: ${SEARCH_MATCHES}) {
    media(search: $search, type: MANGA, sort: [SEARCH_MATCH], isAdult: $adult, countryOfOrigin: $country, format_not_in: [NOVEL]) { ...card }
  }
}
${CARD}`;
const ABOUT_FIELDS = `...card
    relations { edges { relationType(version: 2) node { ...card } } }
    recommendations(sort: [RATING_DESC], perPage: 25) { nodes { rating mediaRecommendation { ...card } } }`;
const ABOUT = `query ($id: Int) { Media(id: $id, type: MANGA) { ${ABOUT_FIELDS} } }
${CARD}`;
const FIND = `query ($search: String) { Media(search: $search, type: MANGA, format_not_in: [NOVEL]) { ${ABOUT_FIELDS} } }
${CARD}`;
const COVER = `query ($id: Int) { Media(id: $id) { id coverImage { extraLarge large } } }`;
/** A reader's list comes this many series at a time, the most AniList gives. */
const LIST_CHUNK = 500;
/** A reader's manga list, without the lists they made themselves: those hold the same series again. */
const READER_LIST = `query ($user: String, $chunk: Int) {
  MediaListCollection(userName: $user, type: MANGA, chunk: $chunk, perChunk: ${LIST_CHUNK}) {
    hasNextChunk
    lists { isCustomList entries { status progress updatedAt media { ...card chapters } } }
  }
}
${CARD}`;
/** Series by their MyAnimeList ids, as many as a page holds. */
const BY_MAL = `query ($ids: [Int]) {
  Page(perPage: ${MOST_MAL_IDS}) { media(idMal_in: $ids, type: MANGA) { idMal ...card } }
}
${CARD}`;
/** Series by their AniList ids, as many as a page holds. */
const BY_IDS = `query ($ids: [Int]) {
  Page(perPage: ${MOST_MAL_IDS}) { media(id_in: $ids, type: MANGA) { ...card } }
}
${CARD}`;
/** Where a series is on a reader's list, by Breader's names: rereading is reading. */
const LIST_STATUS: Record<string, ListStatus> = {
  CURRENT: 'reading',
  REPEATING: 'reading',
  PLANNING: 'planning',
  COMPLETED: 'completed',
  PAUSED: 'paused',
  DROPPED: 'dropped',
};

interface RawMedia {
  id: number;
  idMal?: number | null;
  type?: string | null;
  format?: string | null;
  status?: string | null;
  countryOfOrigin?: string | null;
  isAdult?: boolean | null;
  title?: { romaji?: string | null; english?: string | null; native?: string | null } | null;
  synonyms?: Array<string | null> | null;
  coverImage?: { extraLarge?: string | null; large?: string | null } | null;
  startDate?: { year?: number | null } | null;
  tags?: Array<{ name?: string | null } | null> | null;
  /** Only a reader's list asks for it. */
  chapters?: number | null;
}
interface RawListEntry {
  status?: string | null;
  progress?: number | null;
  /** In seconds. */
  updatedAt?: number | null;
  media?: RawMedia | null;
}
interface RawReaderList {
  hasNextChunk?: boolean | null;
  lists?: Array<{ isCustomList?: boolean | null; entries?: Array<RawListEntry | null> | null } | null> | null;
}

interface RawAbout extends RawMedia {
  relations?: { edges?: Array<{ relationType?: string | null; node?: RawMedia | null } | null> | null } | null;
  recommendations?: { nodes?: Array<{ rating?: number | null; mediaRecommendation?: RawMedia | null } | null> | null } | null;
}

/** A list of AniList's, as Browse asks for it. */
export interface AniListAsk {
  sort: AniListSort;
  page: number;
  adult: boolean;
  adultOnly: boolean;
  kinds: MangaKind[];
}

/** A search of AniList's, as Browse asks for it. */
export interface AniListSearchAsk {
  q: string;
  adult: boolean;
  adultOnly: boolean;
  kinds: MangaKind[];
}

export interface AniList {
  list(ask: AniListAsk): Promise<AniListPage>;
  /** Its best matches for a search, one page of them (next is null). */
  search(ask: AniListSearchAsk): Promise<AniListPage>;
  /** A series by its AniList id; adult: 18+ series among those it names too. */
  about(id: number, adult: boolean): Promise<AniListAbout>;
  /** The series AniList finds by this title, or null when it finds none. */
  find(title: string, adult: boolean): Promise<AniListAbout | null>;
  cover(id: number, size: CoverWidth): Promise<Cover>;
  /** A series' card by its AniList id: from a list or page it came in, else asked of AniList. */
  card(id: number): Promise<AniCard>;
  /** A series' card when one's kept, without asking AniList. */
  cardKept(id: number): Promise<AniCard | undefined>;
  /** The series from its lists whose names are closest to what's typed, asking no one (names.ts). */
  names(ask: NamesAsk): AniCard[];
  /** The one known kind of the series from its lists going by this whole name, asking no one. */
  kindNamed(name: string): MangaKind | null;
  /** A reader's manga list, by their user name: every series on it a reader can read, novels left out. */
  readerList(user: string): Promise<ListEntry[]>;
  /** Cards by MyAnimeList ids, MOST_MAL_IDS at most: one AniList doesn't know, or can't show, is left out. */
  byMal(ids: number[]): Promise<Record<string, AniCard>>;
  /** Cards by AniList ids, MOST_MAL_IDS at most: one AniList doesn't know, or can't show, is left out. */
  byIds(ids: number[]): Promise<Record<string, AniCard>>;
}

export interface AniListOptions {
  covers: Covers;
  fetch?: typeof fetch;
  store?: Store | null;
  /** Calls a window. Tests go faster. */
  pace?: [number, number];
}

const busy = () => new ApiError(503, 'anilist_busy', 'AniList is busy just now. Try again in a minute.');
const unreachable = () => new ApiError(503, 'anilist_unreachable', 'Breader can’t reach AniList just now. Try again in a minute.');
const notFound = () => new ApiError(404, 'anilist_not_found', 'AniList doesn’t have that.');
/** AniList said no (403): a reader's private list, or AniList shutting Breader out for a while, never "it has none". */
const refused = () => new ApiError(503, 'anilist_refused', 'Breader can’t reach AniList just now. Try again in a minute.');
/** No user by that name, or one whose list is private. */
export const noList = () => new ApiError(404, 'list_not_found', 'No public list by that name.');

/** A reader's list AniList won't give: no such user, or their list kept private (MyAnimeList says it the same way). */
function listMissing(code: string): boolean {
  if (code === 'anilist_not_found') return true;
  if (code === 'anilist_refused') return true;
  return false;
}

const never = (m: RawMedia) => (m.tags ?? []).some((t) => NEVER_TAGS.has((t?.name ?? '').trim().toLowerCase()));

function namesOf(m: RawMedia): string[] {
  const all = [m.title?.english, m.title?.romaji, m.title?.native, ...(m.synonyms ?? [])];
  return [...new Set(all.map((t) => (t ?? '').trim()).filter(Boolean))].slice(0, 20);
}

/** How a search is kept: the same however it's spaced or capitalised. */
export function searchKey(q: string): string {
  return q.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** What AniList is asked to filter by, and the key part saying so, for these kinds and 18+ choices. */
function filtersOf(ask: { adult: boolean; adultOnly: boolean; kinds: MangaKind[] }) {
  let adult: boolean | null = false;
  if (ask.adultOnly) adult = true;
  else if (ask.adult) adult = null;
  // One kind is asked for by its country; some kinds but not all are picked out of every one.
  let country: string | null = null;
  if (ask.kinds.length === 1) country = COUNTRY_OF[ask.kinds[0]] ?? null;
  // A filter left null is one AniList matches against null, so one not wanted is left out.
  const vars: Record<string, unknown> = {};
  if (adult !== null) vars.adult = adult;
  if (country) vars.country = country;
  let shown = 'safe';
  if (adult === null) shown = 'any';
  else if (adult) shown = 'only18';
  const key = [shown, [...ask.kinds].sort().join('+')].join(':');
  return { vars, key };
}

/** The cards of a kind wanted: when some kinds but not all are, those AniList gave of the rest go. */
function ofKinds(items: AniCard[], kinds: MangaKind[]): AniCard[] {
  if (kinds.length >= MANGA_KINDS.length) return items;
  return items.filter((c) => c.kind !== null && kinds.includes(c.kind));
}

/** AniList's cover for a series: the biggest it has. */
const coverOf = (m: RawMedia) => m.coverImage?.extraLarge || m.coverImage?.large || null;

function cardOf(m: RawMedia): AniCard {
  const names = namesOf(m);
  let kind: MangaKind | null = null;
  if (m.countryOfOrigin) kind = COUNTRY[m.countryOfOrigin] ?? 'comics';
  return {
    id: m.id,
    title: m.title?.english?.trim() || m.title?.romaji?.trim() || names[0] || 'Untitled',
    names,
    cover: !!coverOf(m),
    kind,
    format: FORMAT[m.format ?? ''] ?? 'Manga',
    status: STATUS[m.status ?? ''] ?? null,
    year: m.startDate?.year ?? null,
    adult: !!m.isAdult,
  };
}

/** A series that can be brought in from a reader's list: a manga, not a novel, and never a tag no one is shown. */
const listable = (m: RawMedia | null | undefined): m is RawMedia => !!m && m.format !== 'NOVEL' && !never(m);

/** How many chapters a series has, when it's said: a list's 0 means it doesn't know. */
export function chaptersIn(n: number | null | undefined): number | null {
  if (!n || n < 0) return null;
  return n;
}

/** A reader's list's series as Breader keeps them, each once: a series on two of their lists keeps the first. */
export function entriesOf(raw: RawReaderList[]): ListEntry[] {
  const entries: ListEntry[] = [];
  const seen = new Set<number>();
  for (const chunk of raw) {
    for (const list of chunk.lists ?? []) {
      if (!list || list.isCustomList) continue;
      for (const e of list.entries ?? []) {
        const m = e?.media;
        const status = LIST_STATUS[e?.status ?? ''];
        if (!listable(m) || !status || seen.has(m.id)) continue;
        seen.add(m.id);
        const card = cardOf(m);
        const chapters = Math.max(0, e?.progress ?? 0);
        let at: number | null = null;
        if (e?.updatedAt && e.updatedAt > 0) at = e.updatedAt * 1000;
        entries.push({ id: m.id, title: card.title, status, chapters, of: chaptersIn(m.chapters), at, card });
      }
    }
  }
  return entries;
}

/** A related or similar series that can be shown: a manga (not an anime), not a novel, and not for adults unless they're shown. */
const showable = (m: RawMedia | null | undefined, adult: boolean): m is RawMedia =>
  !!m && m.type === 'MANGA' && m.format !== 'NOVEL' && !never(m) && (adult || !m.isAdult);

export function makeAniList(opts: AniListOptions): AniList {
  const fetchFn = opts.fetch ?? fetch;
  const [count, per] = opts.pace ?? [25, MINUTE];
  const pace = new Pace(count, per, 20_000, { name: 'anilist:api' });
  // Without a shared store, memory alone keeps them.
  const store: Store = opts.store ?? { get: async () => undefined, set: async () => {} };
  // Each kind kept in memory too (both()), so AniList's limit holds with Redis away.
  // A list's page is asked again after 6 hours, and given at once for a month meanwhile.
  const lists = new Memo<AniListPage>(both(new MemoryStore(1000), store), 'anilist:v1:list', 6 * HOUR, 30 * DAY);
  /** A search's matches change only as AniList adds series, so they're given at once for a month, asked again after a day. */
  const searches = new Memo<AniCard[]>(both(new MemoryStore(2000), store), 'anilist:v1:search', DAY, 30 * DAY);
  const abouts = new Memo<RawAbout>(both(new MemoryStore(500), store), 'anilist:v1:about', DAY, 7 * DAY);
  /** The id a title finds, or 0 when it finds none. */
  const finds = new Memo<number>(both(new MemoryStore(5000), store), 'anilist:v1:find', 7 * DAY, 30 * DAY);
  /**
   * Where each series' cover is, from the lists and series it came in: in this process's memory as
   * well as the store, so a list's covers never ask AniList again, even with Redis away.
   */
  const coverUrls = new Memo<string>(both(new MemoryStore(50_000), store), 'anilist:v1:cover-url', 30 * DAY);
  /** Each series' card, from the lists and series it came in, for looking it up on the sites by its id. */
  const cards = new Memo<AniCard>(both(new MemoryStore(20_000), store), 'anilist:v1:card', 7 * DAY, 30 * DAY);
  /** The names of every series in a list fetched since the server started, the warm-up's included. */
  const names = new Names();

  async function call<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    try {
      await pace.take();
    } catch {
      throw busy();
    }
    let res: Response;
    try {
      res = await fetchFn(API, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': USER_AGENT },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      log.warn({ err }, 'AniList didn’t answer');
      throw unreachable();
    }
    if (res.status === 429) {
      const after = Number(res.headers.get('retry-after')) * 1000;
      pace.hold(Date.now() + Math.min(MINUTE, after > 0 ? after : 30_000));
      throw busy();
    }
    const body = (await res.json().catch(() => null)) as { data?: T; errors?: Array<{ status?: number }> } | null;
    if (res.status === 404 || body?.errors?.some((e) => e.status === 404)) throw notFound();
    // Only a reader's list takes this as none (a private one, "Private User"): elsewhere a 403 is
    // AniList shutting Breader out, and a series looked up meanwhile must not be kept as missing.
    if (res.status === 403 || body?.errors?.some((e) => e.status === 403)) throw refused();
    if (!res.ok || !body?.data) {
      log.warn({ status: res.status }, 'AniList refused a call');
      throw unreachable();
    }
    return body.data;
  }

  /** Keeps where each series' cover is, for its cover's route, and its card. */
  function noteCovers(media: Array<RawMedia | null | undefined>) {
    for (const m of media) {
      if (!m) continue;
      const url = coverOf(m);
      if (url) coverUrls.set(String(m.id), url);
      if (m.type !== 'ANIME' && !never(m)) cards.set(String(m.id), cardOf(m));
    }
  }

  function aboutOf(m: RawAbout, adult: boolean): AniListAbout {
    const related: AniRelated[] = [];
    const seen = new Set<number>([m.id]);
    for (const e of m.relations?.edges ?? []) {
      const relation = RELATION[e?.relationType ?? ''];
      const node = e?.node;
      if (!relation || !showable(node, adult) || seen.has(node.id)) continue;
      seen.add(node.id);
      related.push({ ...cardOf(node), relation });
    }
    related.sort((a, b) => RELATION_ORDER.indexOf(a.relation) - RELATION_ORDER.indexOf(b.relation));
    const similar: AniCard[] = [];
    for (const n of m.recommendations?.nodes ?? []) {
      const r = n?.mediaRecommendation;
      // Rated down by more readers than up: not like it, whatever someone said.
      if ((n?.rating ?? 0) <= 0 || !showable(r, adult) || seen.has(r.id)) continue;
      seen.add(r.id);
      similar.push(cardOf(r));
      if (similar.length === MOST_SIMILAR) break;
    }
    return { ...cardOf(m), related, similar };
  }

  function rawAbout(id: number) {
    return abouts.get(String(id), async () => {
      const r = await call<{ Media: RawAbout | null }>(ABOUT, { id });
      if (!r.Media) throw notFound();
      noteAbout(r.Media);
      return r.Media;
    });
  }

  function noteAbout(m: RawAbout) {
    noteCovers([m, ...(m.relations?.edges ?? []).map((e) => e?.node), ...(m.recommendations?.nodes ?? []).map((n) => n?.mediaRecommendation)]);
  }

  async function coverUrl(id: number): Promise<string> {
    return coverUrls.get(String(id), async () => {
      const r = await call<{ Media: RawMedia | null }>(COVER, { id });
      const url = r.Media && coverOf(r.Media);
      if (!url) throw notFound();
      return url;
    });
  }

  async function picture(url: string): Promise<Picture> {
    let host = '';
    try {
      host = new URL(url).host;
    } catch {
      // Not a url: as below.
    }
    if (!COVER_HOSTS.test(host)) throw notFound();
    try {
      const res = await fetchFn(url, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(20_000) });
      if (res.ok) {
        const data = new Uint8Array(await res.arrayBuffer());
        const type = pictureType(data);
        if (type) return { data, type };
      }
    } catch {
      // As below.
    }
    throw unreachable();
  }

  async function about(id: number, adult: boolean): Promise<AniListAbout> {
    const m = await rawAbout(id);
    if (never(m) || (!adult && m.isAdult)) throw notFound();
    return aboutOf(m, adult);
  }

  return {
    about,

    card(id) {
      return cards.get(String(id), async () => {
        const m = await rawAbout(id);
        if (never(m)) throw notFound();
        return cardOf(m);
      });
    },

    cardKept(id) {
      return cards.peek(String(id));
    },

    async list(ask) {
      const filters = filtersOf(ask);
      const key = [ask.sort, ask.page, filters.key].join(':');
      const page = await lists.get(key, async () => {
        const vars = { ...filters.vars, page: ask.page, sort: [SORT[ask.sort]] };
        const r = await call<{ Page: { pageInfo?: { hasNextPage?: boolean }; media?: RawMedia[] } }>(LIST, vars);
        const media = (r.Page.media ?? []).filter((m) => !never(m));
        noteCovers(media);
        const items = ofKinds(media.map(cardOf), ask.kinds);
        const more = !!r.Page.pageInfo?.hasNextPage;
        let next: number | null = null;
        if (more && ask.page < 100) next = ask.page + 1;
        return { items, next, more };
      });
      // Kept or fetched, its series' names are known from now on.
      let from = (ask.page - 1) * PER_PAGE;
      if (ask.sort !== 'popular') from += OTHER_LISTS;
      page.items.forEach((card, i) => names.add(card, from + i));
      return page;
    },

    names(ask) {
      return names.look(ask);
    },

    kindNamed(name) {
      return names.kindNamed(name);
    },

    async search(ask) {
      const q = searchKey(ask.q);
      if (!q) return { items: [], next: null };
      const filters = filtersOf(ask);
      const items = await searches.get(`${filters.key}:${q}`, async () => {
        const r = await call<{ Page: { media?: RawMedia[] } }>(SEARCH, { ...filters.vars, search: q });
        const media = (r.Page.media ?? []).filter((m) => !never(m));
        noteCovers(media);
        return ofKinds(media.map(cardOf), ask.kinds);
      });
      return { items, next: null };
    },

    async find(title, adult) {
      const id = await finds.get(title.toLowerCase(), async () => {
        try {
          const r = await call<{ Media: RawAbout | null }>(FIND, { search: title });
          if (!r.Media) return 0;
          noteAbout(r.Media);
          abouts.set(String(r.Media.id), r.Media);
          return r.Media.id;
        } catch (e) {
          if (e instanceof ApiError && e.code === 'anilist_not_found') return 0;
          throw e;
        }
      });
      if (!id) return null;
      try {
        return await about(id, adult);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'anilist_not_found') return null;
        throw e;
      }
    },

    async cover(id, size) {
      const url = await coverUrl(id);
      return opts.covers.get(`al:${id}`, `al:${id}`, size, () => picture(url));
    },

    async readerList(user) {
      const chunks: RawReaderList[] = [];
      let chunk = 1;
      let more = true;
      while (more) {
        const got = await call<{ MediaListCollection: RawReaderList | null }>(READER_LIST, { user, chunk })
          .then((r) => r.MediaListCollection)
          .catch((e: unknown) => {
            if (e instanceof ApiError && listMissing(e.code)) return null;
            throw e;
          });
        if (!got) throw noList();
        for (const list of got.lists ?? []) noteCovers((list?.entries ?? []).map((e) => e?.media));
        chunks.push(got);
        more = !!got.hasNextChunk;
        chunk++;
      }
      return entriesOf(chunks);
    },

    async byMal(ids) {
      const out: Record<string, AniCard> = {};
      if (ids.length === 0) return out;
      const r = await call<{ Page: { media?: RawMedia[] } }>(BY_MAL, { ids });
      const media = r.Page.media ?? [];
      noteCovers(media);
      for (const m of media) {
        if (!m.idMal || !listable(m)) continue;
        out[m.idMal] = cardOf(m);
      }
      return out;
    },

    async byIds(ids) {
      const out: Record<string, AniCard> = {};
      if (ids.length === 0) return out;
      const r = await call<{ Page: { media?: RawMedia[] } }>(BY_IDS, { ids });
      const media = r.Page.media ?? [];
      noteCovers(media);
      for (const m of media) {
        if (!listable(m)) continue;
        out[m.id] = cardOf(m);
      }
      return out;
    },
  };
}
