import {
  ADULT_RATINGS,
  KNOWN_KINDS,
  langsIn,
  MANGA_KINDS,
  MANGA_LAST_OFFSET,
  MANGA_PAGE,
  type MangaCard,
  type MangaChapter,
  type MangaChapters,
  type MangaKind,
  type MangaLink,
  type MangaRating,
  type MangaSeries,
  type MangaSort,
} from '@breader/shared';
import { Memo, near, type Store } from '../lib/cache.ts';
import { ApiError } from '../lib/errors.ts';
import { log } from '../log.ts';
import type { Cover, Covers, CoverWidth } from './covers.ts';
import { pictureType, type Disk, type Picture, type Pooled } from './disk.ts';
import { WARM, wantedName, wantedSide, type Found, type Lot, type Place, type Wanted } from './find.ts';
import { web } from './genres.ts';
import { Busy, Gate, Pace } from './pace.ts';
import { plain } from './plain.ts';
import { caughtUp, firstMissing, highest } from './readable.ts';

/*
 * MangaDex, as its rules ask (api.mangadex.org/docs): a User-Agent that says who's asking, about
 * five calls a second from one address and forty a minute for a chapter's pages, every page
 * fetched from MangaDex@Home reported back, and its scanlation groups credited (the app shows them
 * with each chapter). Answers are kept a while (in Redis when there's one, lib/cache.ts), pages on
 * disk (disk.ts), so readers ask it little.
 * Series tagged loli or shota are never shown, whatever else is allowed. A search shows only series
 * every chapter of can be read here (readable.ts), as a reader would otherwise find most of one is
 * links or gaps. It's one of the places a search looks (find.ts).
 */

export const USER_AGENT = 'Breader/1.0 (+https://breader.site)';
const API = 'https://api.mangadex.org';
const UPLOADS = 'https://uploads.mangadex.org';
const REPORT = 'https://api.mangadex.network/report';

const NEVER_NAMES = new Set(['loli', 'shota']);
const NEVER_IDS = ['2d1f5d56-a1e5-4d0d-a961-2193588b08ec', 'ddefd648-5140-4e5f-ba18-4eca4071d19b'];
/** MangaDex's "Doujinshi" format tag: fan-made works. */
export const DOUJINSHI_ID = 'b13b2a48-c720-44a9-9c77-39c9979373fb';
/** MangaDex's "Anthology" format tag: short works by many hands, around a series or a theme. */
export const ANTHOLOGY_ID = '51d83883-4103-437c-b4b1-731cb73d786c';
/** Left out of a search unless it asks for them (its doujinshi switch). */
const SIDE_WORKS = [DOUJINSHI_ID, ANTHOLOGY_ID];
/** The languages manga, manhwa and manhua are first published in. Comics are every other. */
const ORIGINALS: Array<[MangaKind, string[]]> = [
  ['manga', ['ja']],
  ['manhwa', ['ko']],
  ['manhua', ['zh', 'zh-hk']],
];
const SAFE: MangaRating[] = ['safe', 'suggestive'];
const ALL: MangaRating[] = [...SAFE, ...ADULT_RATINGS];
/** A chapter list comes this many at a time, MangaDex's most. */
const FEED = 500;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/**
 * How long a list, a series, its chapters and whether it can be read are kept on past their time,
 * given at once while they're fetched again behind (lib/cache.ts): a day's prefetch (prefetch.ts)
 * and readers keep them current, and no one waits for them.
 */
const KEPT = 3 * DAY;
/** A search finding nothing readable goes on to MangaDex's next results, this many lots at most… */
const LOTS = 6;
/** …and not once it has taken this long, so the reader sees something. */
const BUDGET = 8_000;
/** Browsing, a lot goes on till it has this many, so the first screen isn't one card. A search by name stops at the first. */
const ENOUGH = 6;

const ORDER: Record<MangaSort, string> = {
  relevance: 'relevance',
  popular: 'followedCount',
  latest: 'latestUploadedChapter',
  new: 'createdAt',
  rated: 'rating',
};

interface Rel {
  id: string;
  type: string;
  attributes?: Record<string, unknown>;
}
interface RawTag {
  id: string;
  attributes?: { name?: Record<string, string>; group?: string };
}
interface RawManga {
  id: string;
  attributes: {
    title?: Record<string, string>;
    altTitles?: Array<Record<string, string>>;
    description?: Record<string, string>;
    links?: Record<string, string> | null;
    originalLanguage?: string;
    publicationDemographic?: string | null;
    status?: string | null;
    /** Its last chapter's number, once it has ended. */
    lastChapter?: string | null;
    /** The newest chapter uploaded, in any language. */
    latestUploadedChapter?: string | null;
    year?: number | null;
    contentRating?: MangaRating;
    tags?: RawTag[];
    availableTranslatedLanguages?: Array<string | null>;
  };
  relationships?: Rel[];
}
interface RawChapter {
  id: string;
  attributes: {
    volume?: string | null;
    chapter?: string | null;
    title?: string | null;
    externalUrl?: string | null;
    publishAt?: string;
    readableAt?: string;
    pages?: number;
    isUnavailable?: boolean;
  };
  relationships?: Rel[];
}
interface RawAggregate {
  volumes?: Record<string, { chapters?: Record<string, { chapter?: string }> }>;
}
interface AtHome {
  baseUrl: string;
  chapter: { hash: string; data: string[]; dataSaver: string[] };
}

export interface MangaDex {
  /** Where a search looks in MangaDex. */
  place(w: Wanted): Place;
  series(id: string, adult: boolean): Promise<MangaSeries>;
  chapters(id: string, lang: string): Promise<MangaChapters>;
  /** Page n of a chapter (from 0), or its data-saver copy. quiet: not counted as read (disk.ts). */
  page(chapterId: string, n: number, saver: boolean, quiet?: boolean): Promise<Picture>;
  /** How many full size pages a chapter has. */
  pages(chapterId: string): Promise<number>;
  /** A series' cover at a width; early: the prefetch's (covers.ts). */
  cover(mangaId: string, file: string, size: '256' | '512', early?: number): Promise<Cover>;
  /** Checks Popular's and Updated's first screens ahead of readers. */
  warm(): Promise<void>;
}

export interface MangaDexOptions {
  /** Where pages are kept. */
  disk: Disk;
  covers: Covers;
  fetch?: typeof fetch;
  /** Calls a window: MangaDex's API overall, and its page servers' addresses. Tests go faster. */
  pace?: { api: [number, number]; home: [number, number] };
  /** Where its answers are kept: Redis, when the server has one. Without, in memory. */
  store?: Store | null;
  /**
   * A chapter's page from the storage pool (manga/pool.ts), asked before the site; null when the
   * pool hasn't it. Full size pages only.
   */
  pooled?: Pooled | null;
}

const notFound = () => new ApiError(404, 'manga_not_found', 'MangaDex doesn’t have that, or it’s been taken down.');
const busy = () => new ApiError(503, 'manga_busy', 'MangaDex is busy just now. Try again in a minute.');
const unreachable = () => new ApiError(503, 'manga_unreachable', 'Breader can’t reach MangaDex just now. Try again in a minute.');
const adultOnly = () => new ApiError(403, 'manga_adult', 'This series is for adults. Turn on Show 18+ to see it.');
/** MangaDex's firewall turned a call away (it does for searches like "etc/passwd"): not that it can't be reached. */
const refused = () => new ApiError(422, 'manga_refused', 'MangaDex turned that away.');
const searchRefused = () => new ApiError(422, 'manga_refused', 'MangaDex won’t search for that.');

/**
 * A search as MangaDex is asked it, its angle brackets taken out: its firewall turns away searches
 * with some ("<script>", "<svg", "<style>"), and a title never needs them.
 */
export function askable(q: string): string {
  const plainer = q.replace(/[<>]/g, ' ');
  return plainer.replace(/\s+/g, ' ').trim();
}

/** The only codes MangaDex takes for a language. Sites have some in others: fil, ceb. */
const DEX_LANG = /^[a-z]{2}(-[a-z]{2})?$/;

/** What a search asks MangaDex, but for where in its results. */
interface Ask {
  q?: string;
  lang?: string;
  field: string;
  adult: boolean;
  /** 18+ series alone. */
  adultOnly?: boolean;
  doujinshi: boolean;
  /** Doujinshi and anthologies alone. */
  sideOnly?: boolean;
  /** In MANGA_KINDS' order. */
  kinds: MangaKind[];
}

/** Whether every chapter of a series can be read here in a language, and as of which upload. */
interface Verdict {
  upload: string | null;
  ok: boolean;
}

/** The text in a language, English when there's no such, or whatever there is. */
function pick(text: Record<string, string> | undefined, lang = 'en'): string | undefined {
  if (!text) return undefined;
  return text[lang] || text.en || Object.values(text).find(Boolean);
}

const rels = (x: { relationships?: Rel[] }, type: string) => (x.relationships ?? []).filter((r) => r.type === type);
const names = (x: { relationships?: Rel[] }, type: string) =>
  [...new Set(rels(x, type).map((r) => String(r.attributes?.name ?? '').trim()).filter(Boolean))];

const LINKS: Record<string, { kind: MangaLink['kind']; label: string; url: (v: string) => string }> = {
  engtl: { kind: 'official', label: 'Official English', url: (v) => v },
  raw: { kind: 'official', label: 'Official original', url: (v) => v },
  bw: { kind: 'store', label: 'BookWalker', url: (v) => `https://bookwalker.jp/${v.replace(/^\/+/, '')}` },
  amz: { kind: 'store', label: 'Amazon', url: (v) => v },
  ebj: { kind: 'store', label: 'eBookJapan', url: (v) => v },
  cdj: { kind: 'store', label: 'CDJapan', url: (v) => v },
  al: { kind: 'info', label: 'AniList', url: (v) => `https://anilist.co/manga/${encodeURIComponent(v)}` },
  mal: { kind: 'info', label: 'MyAnimeList', url: (v) => `https://myanimelist.net/manga/${encodeURIComponent(v)}` },
  mu: {
    kind: 'info',
    label: 'MangaUpdates',
    url: (v) => (/^\d+$/.test(v) ? `https://www.mangaupdates.com/series.html?id=${v}` : `https://www.mangaupdates.com/series/${encodeURIComponent(v)}`),
  },
  ap: { kind: 'info', label: 'Anime-Planet', url: (v) => `https://www.anime-planet.com/manga/${encodeURIComponent(v)}` },
  kt: { kind: 'info', label: 'Kitsu', url: (v) => `https://kitsu.app/manga/${encodeURIComponent(v)}` },
  nu: { kind: 'info', label: 'Novel Updates', url: (v) => `https://www.novelupdates.com/series/${encodeURIComponent(v)}` },
};

function linksOf(links: Record<string, string> | null | undefined): MangaLink[] {
  const out: MangaLink[] = [];
  for (const [k, def] of Object.entries(LINKS)) {
    const v = links?.[k]?.trim();
    const url = v ? web(def.url(v)) : null;
    if (url) out.push({ kind: def.kind, label: def.label, url });
  }
  return out;
}

/** What kind a series is, by the language it was first published in. */
export function kindOf(original: string): MangaKind {
  for (const [kind, langs] of ORIGINALS) {
    if (langs.includes(original)) return kind;
  }
  return 'comics';
}

/**
 * MangaDex's filter for some kinds, by the languages they're first published in. Comics are every
 * language but a few, so with comics the kinds left out are left out by their languages; without,
 * only the languages of the kinds asked are.
 */
function originals(kinds: MangaKind[]): { only: string[]; not: string[] } {
  const only: string[] = [];
  const not: string[] = [];
  for (const [kind, langs] of ORIGINALS) {
    if (kinds.includes(kind)) only.push(...langs);
    else not.push(...langs);
  }
  if (kinds.includes('comics')) return { only: [], not };
  return { only, not: [] };
}

/** Sexual content with children: never shown, by tag. */
export function never(m: RawManga): boolean {
  return (m.attributes.tags ?? []).some((t) => NEVER_IDS.includes(t.id) || NEVER_NAMES.has((t.attributes?.name?.en ?? '').trim().toLowerCase()));
}

const STATUS = new Set(['ongoing', 'completed', 'hiatus', 'cancelled']);
const DEMOGRAPHIC = new Set(['shounen', 'shoujo', 'josei', 'seinen']);
const TAG_GROUPS = new Set(['genre', 'theme', 'format', 'content']);

function card(m: RawManga): MangaCard {
  const a = m.attributes;
  const file = rels(m, 'cover_art')[0]?.attributes?.fileName;
  return {
    id: m.id,
    title: pick(a.title)?.trim() || pick(a.altTitles?.[0])?.trim() || 'Untitled',
    cover: typeof file === 'string' && /^[\w-]{1,80}\.(jpe?g|png|webp|gif)$/i.test(file) ? file : null,
    rating: a.contentRating && ALL.includes(a.contentRating) ? a.contentRating : 'safe',
    status: a.status && STATUS.has(a.status) ? (a.status as MangaCard['status']) : null,
    year: typeof a.year === 'number' ? a.year : null,
    langs: [...new Set((a.availableTranslatedLanguages ?? []).filter((l): l is string => !!l))],
    original: a.originalLanguage ?? 'ja',
    kind: kindOf(a.originalLanguage ?? 'ja'),
    authors: names(m, 'author'),
    side: (a.tags ?? []).some((t) => SIDE_WORKS.includes(t.id)),
  };
}

/** Every name a series goes by: its title and its other titles, in every language. */
function namesOf(m: RawManga): string[] {
  const out: string[] = [];
  for (const t of [m.attributes.title ?? {}, ...(m.attributes.altTitles ?? [])]) {
    for (const name of Object.values(t)) out.push(name);
  }
  return out;
}

function details(m: RawManga): MangaSeries {
  const a = m.attributes;
  const base = card(m);
  const alt = (a.altTitles ?? []).flatMap((t) => Object.values(t)).map((t) => t.trim()).filter((t) => t && t !== base.title);
  return {
    ...base,
    altTitles: [...new Set(alt)].slice(0, 12),
    description: plain(pick(a.description) ?? ''),
    tags: (a.tags ?? [])
      .map((t) => ({ name: pick(t.attributes?.name)?.trim() ?? '', group: (t.attributes?.group ?? 'genre') as MangaSeries['tags'][number]['group'] }))
      .filter((t) => t.name && TAG_GROUPS.has(t.group)),
    demographic: a.publicationDemographic && DEMOGRAPHIC.has(a.publicationDemographic) ? (a.publicationDemographic as MangaSeries['demographic']) : null,
    artists: names(m, 'artist'),
    links: linksOf(a.links),
    page: `https://mangadex.org/title/${m.id}`,
  };
}

function chapterOf(c: RawChapter): MangaChapter | null {
  const a = c.attributes;
  if (a.isUnavailable) return null;
  const external = web(a.externalUrl);
  const pages = typeof a.pages === 'number' && a.pages > 0 ? Math.floor(a.pages) : 0;
  if (!external && !pages) return null;
  // Held back by its group for a while: not readable yet.
  const at = Date.parse(a.readableAt ?? a.publishAt ?? '');
  if (at > Date.now()) return null;
  return {
    id: c.id,
    chapter: a.chapter?.trim() || null,
    volume: a.volume?.trim() || null,
    title: a.title?.trim() || null,
    pages: external ? 0 : pages,
    external,
    groups: rels(c, 'scanlation_group').map((g) => ({ id: g.id, name: String(g.attributes?.name ?? '').trim() || 'A group' })),
    at: Number.isFinite(at) ? at : 0,
  };
}

/** The language a series is read in when any will do: English when it has it, or else the first it lists. */
function readingLanguage(m: RawManga): string | null {
  const langs = card(m).langs;
  if (langs.includes('en')) return 'en';
  return langs[0] ?? null;
}

type Query = Record<string, string | number | string[] | undefined>;
/** MangaDex's lists go as name[]=a&name[]=b. */
const query = (q: Query): Array<[string, string]> =>
  Object.entries(q).flatMap(([k, v]): Array<[string, string]> =>
    v === undefined ? [] : Array.isArray(v) ? v.map((x) => [`${k}[]`, x]) : [[k, String(v)]],
  );

export function makeMangaDex(opts: MangaDexOptions): MangaDex {
  const fetchFn = opts.fetch ?? fetch;
  const disk = opts.disk;
  const [apiCount, apiPer] = opts.pace?.api ?? [4, 1000];
  const [homeCount, homePer] = opts.pace?.home ?? [35, MINUTE];
  const apiPace = new Pace(apiCount, apiPer, 20_000, { name: 'mangadex:api' });
  const homePace = new Pace(homeCount, homePer, 30_000, { name: 'mangadex:home' });
  const images = new Gate(8, 30_000, { name: 'mangadex:img' });

  /** Answers of a kind, kept so long (and on until `keep`): in the store when there's one, or else in memory, up to `max` of them. */
  function memo<T>(kind: string, ttl: number, max: number, keep = ttl): Memo<T> {
    return new Memo<T>(near(opts.store, max), `manga:v1:${kind}`, ttl, keep);
  }
  const lists = memo<{ data: RawManga[]; total: number }>('search', 10 * MINUTE, 300, KEPT);
  const seriesMemo = memo<RawManga>('series', 6 * HOUR, 3000, KEPT);
  const feeds = memo<MangaChapters>('chapters', 10 * MINUTE, 300, KEPT);
  const verdicts = memo<Verdict>('readable', DAY, 20_000, KEPT);
  const homes = memo<AtHome>('at-home', 10 * MINUTE, 500);
  /** The series each chapter is in, so its pages can be checked: from its series' list, or asked. */
  const chapterSeries = memo<string>('chapter-series', 7 * DAY, 100_000);
  const tags = memo<string[]>('tags', DAY, 1);
  let warming = false;

  async function get(url: string, timeout: number, init: RequestInit = {}): Promise<Response> {
    const ask = () => fetchFn(url, { ...init, headers: { 'user-agent': USER_AGENT, ...(init.headers as Record<string, string>) }, signal: AbortSignal.timeout(timeout) });
    let error: unknown;
    try {
      return await ask();
    } catch (err) {
      error = err;
    }
    // A connection kept open that MangaDex had closed meanwhile fails at once: once more, on a new one.
    if (error instanceof TypeError) {
      try {
        return await ask();
      } catch (err) {
        error = err;
      }
    }
    log.warn({ err: error, host: new URL(url).host }, 'MangaDex didn’t answer');
    throw unreachable();
  }

  async function call<T>(path: string, params: Array<[string, string]>): Promise<T> {
    try {
      await apiPace.take();
    } catch {
      throw busy();
    }
    const qs = new URLSearchParams(params).toString();
    const res = await get(`${API}${path}${qs ? `?${qs}` : ''}`, 15_000, { headers: { accept: 'application/json' } });
    log.debug({ path, status: res.status }, 'asked MangaDex');
    if (res.status === 429) {
      const at = Number(res.headers.get('x-ratelimit-retry-after')) * 1000;
      apiPace.hold(Math.min(Date.now() + MINUTE, at > Date.now() ? at : Date.now() + 10_000));
      throw busy();
    }
    if (res.status === 404) throw notFound();
    if (res.status === 403) {
      log.warn({ path }, 'MangaDex turned a call away');
      throw refused();
    }
    if (!res.ok) {
      log.warn({ status: res.status, path }, 'MangaDex refused a call');
      throw res.status === 400 ? notFound() : unreachable();
    }
    const body = (await res.json().catch(() => null)) as { result?: string } | null;
    if (body?.result !== 'ok') throw unreachable();
    return body as T;
  }

  const neverIds = () =>
    tags
      .get('never', async () => {
        const r = await call<{ data: RawTag[] }>('/manga/tag', []);
        const ids = r.data.filter((t) => NEVER_NAMES.has((t.attributes?.name?.en ?? '').trim().toLowerCase())).map((t) => t.id);
        return [...new Set([...NEVER_IDS, ...ids])];
      })
      .catch(() => NEVER_IDS);

  const rawSeries = (id: string) =>
    seriesMemo.get(id, async () => (await call<{ data: RawManga }>(`/manga/${id}`, query({ includes: ['cover_art', 'author', 'artist'] }))).data);

  /** The series is one that can be shown at all. */
  async function allowed(id: string): Promise<RawManga> {
    const m = await rawSeries(id);
    if (never(m)) throw notFound();
    return m;
  }

  async function allowChapter(chapterId: string) {
    const seriesId = await chapterSeries.get(chapterId, async () => {
      const r = await call<{ data: RawChapter }>(`/chapter/${chapterId}`, query({ includes: ['manga'] }));
      const id = rels(r.data, 'manga')[0]?.id;
      if (!id) throw notFound();
      return id;
    });
    await allowed(seriesId);
  }

  const atHome = (chapterId: string, fresh: boolean) =>
    homes.get(
      chapterId,
      async () => {
        try {
          await homePace.take();
        } catch {
          throw busy();
        }
        return call<AtHome>(`/at-home/server/${chapterId}`, []);
      },
      fresh,
    );

  /** One lot of MangaDex's results, kept a while. */
  async function list(a: Ask, offset: number) {
    const langs = langsIn(a.lang);
    const listed = langs.filter((l) => DEX_LANG.test(l));
    // It has nothing in the languages asked, and would refuse the ask.
    if (langs.length > 0 && listed.length === 0) return { data: [], total: 0 };
    let rating = a.adult ? 'adult' : 'safe';
    let ratings = a.adult ? ALL : SAFE;
    if (a.adultOnly) {
      rating = 'only';
      ratings = ADULT_RATINGS;
    }
    let doujinshi = 'plain';
    if (a.doujinshi) doujinshi = 'doujinshi';
    if (a.sideOnly) doujinshi = 'side';
    let kinds = a.kinds.join('+');
    if (a.kinds.length === MANGA_KINDS.length) kinds = 'all';
    // Readable in redis-cli: en:followedCount:safe:plain:all:0:frieren
    const key = [a.lang || 'any', a.field, rating, doujinshi, kinds, offset, a.q ?? ''].join(':');
    return lists.get(key, async () => {
      // A new list, so the kept never-list stays as it is.
      const excluded = [...(await neverIds())];
      let included: string[] | undefined;
      let includedMode: string | undefined;
      if (a.sideOnly) {
        included = SIDE_WORKS;
        includedMode = 'OR';
      } else if (!a.doujinshi) {
        excluded.push(...SIDE_WORKS);
      }
      const from = originals(a.kinds);
      const params: Array<[string, string]> = [
        ...query({
          limit: MANGA_PAGE,
          offset,
          title: a.q || undefined,
          includes: ['cover_art', 'author', 'artist'],
          contentRating: ratings,
          includedTags: included,
          includedTagsMode: includedMode,
          excludedTags: excluded,
          excludedTagsMode: 'OR',
          availableTranslatedLanguage: listed.length > 0 ? listed : undefined,
          originalLanguage: from.only,
          excludedOriginalLanguage: from.not,
          hasAvailableChapters: 'true',
        }),
        [`order[${a.field}]`, 'desc'],
      ];
      let r: { data: RawManga[]; total: number };
      try {
        r = await call('/manga', params);
      } catch (e) {
        // A search turned away is said to be one, rather than MangaDex being out of reach.
        if (a.q && e instanceof ApiError && e.code === 'manga_refused') throw searchRefused();
        throw e;
      }
      const data = r.data.filter((m) => !never(m));
      for (const m of data) seriesMemo.set(m.id, m);
      return { data, total: Math.min(r.total, 10_000) };
    });
  }

  /** A series' chapters in a language, those read on its publisher's site too, in as many calls as it takes. */
  function feed(id: string, lang: string, fresh = false): Promise<MangaChapters> {
    const make = async () => {
      const chapters: MangaChapter[] = [];
      for (let offset = 0; offset < 10_000; offset += FEED) {
        const r = await call<{ data: RawChapter[]; total: number }>(`/manga/${id}/feed`, [
          ...query({ limit: FEED, offset, translatedLanguage: [lang], includes: ['scanlation_group'], contentRating: ALL }),
          ['order[volume]', 'asc'],
          ['order[chapter]', 'asc'],
        ]);
        for (const raw of r.data) {
          const c = chapterOf(raw);
          if (!c) continue;
          chapters.push(c);
          chapterSeries.set(c.id, id);
        }
        if (offset + FEED >= r.total) break;
      }
      return { lang, chapters };
    };
    return feeds.get(`${id}:${lang}`, make, fresh);
  }

  /** The newest whole-numbered chapter MangaDex has of a series in any language: 0 when none is numbered. */
  async function newest(id: string): Promise<number> {
    const r = await call<RawAggregate>(`/manga/${id}/aggregate`, []);
    let top = 0;
    for (const volume of Object.values(r.volumes ?? {})) {
      for (const c of Object.values(volume.chapters ?? {})) {
        const n = Math.floor(Number(c.chapter));
        if (n > top) top = n;
      }
    }
    return top;
  }

  /**
   * Every chapter of the series can be read here in the language, as far as MangaDex knows: each
   * whole number from 1 up to its newest in any language. A oneshot counts once it's here.
   */
  async function check(m: RawManga, lang: string, fresh: boolean): Promise<boolean> {
    const { chapters } = await feed(m.id, lang, fresh);
    const here = chapters.filter((c) => !c.external);
    if (here.length === 0) return false;
    const status = card(m).status;
    const last = Math.floor(Number(m.attributes.lastChapter));
    const missing = firstMissing(here);
    // Its own list already lacks one, so there's nothing more to ask.
    if (!caughtUp(status, last, missing, highest(here))) return false;
    return caughtUp(status, last, missing, await newest(m.id));
  }

  /** check(), kept until the series gets a new upload (its chapters are asked again then), or a day at most. */
  async function readable(m: RawManga, lang: string): Promise<boolean> {
    const upload = m.attributes.latestUploadedChapter ?? null;
    const key = `${m.id}:${lang}`;
    const kept = await verdicts.peek(key);
    if (kept && kept.upload === upload) return kept.ok;
    // Found out before its newest upload: checked again, its chapters asked again too.
    let fresh = false;
    if (kept) fresh = true;
    const v = await verdicts.get(key, async () => ({ upload, ok: await check(m, lang, fresh) }), fresh);
    return v.ok;
  }

  /** The languages to try a series in, for a search in lang: the one asked, or those of several it's listed in. */
  function languagesFor(m: RawManga, lang: string | undefined): string[] {
    const asked = langsIn(lang);
    if (asked.length === 1) return asked;
    if (asked.length > 1) {
      const has = card(m).langs;
      return asked.filter((l) => has.includes(l));
    }
    const any = readingLanguage(m);
    if (any === null) return [];
    return [any];
  }

  /** The series' card, when every chapter of it can be read here, in the first of the languages asked it can. */
  async function readableCard(m: RawManga, lang: string | undefined): Promise<MangaCard | null> {
    for (const readIn of languagesFor(m, lang)) {
      try {
        if (await readable(m, readIn)) return { ...card(m), readIn };
      } catch (e) {
        // Taken down since the list was made.
        if (e instanceof ApiError && e.code === 'manga_not_found') return null;
        throw e;
      }
    }
    return null;
  }

  /** MangaDex@Home asks for every page fetched from it, so it can tell which of its servers work. */
  function report(r: { url: string; success: boolean; bytes: number; duration: number; cached: boolean }) {
    void fetchFn(REPORT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT },
      body: JSON.stringify(r),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {});
  }

  /** A picture from one of MangaDex's servers, as long as it is one. */
  async function picture(url: string, fromHome: boolean): Promise<Picture> {
    try {
      return await images.run(async () => {
        const start = Date.now();
        let res: Response | null = null;
        let data: Uint8Array | null = null;
        try {
          res = await get(url, 20_000);
          if (res.ok) data = new Uint8Array(await res.arrayBuffer());
        } catch {
          // As a failure, below.
        }
        const type = data && pictureType(data);
        if (fromHome) {
          report({ url, success: !!type, bytes: data?.byteLength ?? 0, duration: Date.now() - start, cached: (res?.headers.get('x-cache') ?? '').startsWith('HIT') });
        }
        if (!data || !type) throw unreachable();
        return { data, type };
      });
    } catch (e) {
      throw e instanceof Busy ? busy() : e;
    }
  }

  /** A series a search found, as find.ts takes it. */
  async function foundOf(m: RawManga, lang: string | undefined): Promise<Found | null> {
    const c = await readableCard(m, lang);
    if (!c) return null;
    return { item: { kind: 'mangadex', source: 'MangaDex', card: c }, names: namesOf(m), people: [...names(m, 'author'), ...names(m, 'artist')] };
  }

  /**
   * The doujinshi and anthologies of a search by name whose whole name it is: MangaDex's first lot
   * of them, as the closest names come first. One that can't be checked is left out.
   */
  async function sideWorks(ask: Ask, w: Wanted): Promise<Found[]> {
    let listed: { data: RawManga[] };
    try {
      listed = await list(ask, 0);
    } catch (e) {
      log.warn({ err: e }, 'MangaDex’s doujinshi for a search couldn’t be had');
      return [];
    }
    const named = listed.data.filter((m) => wantedSide(namesOf(m), w));
    const each = await Promise.all(named.map((m) => foundOf(m, w.lang).catch(() => null)));
    const found: Found[] = [];
    for (const f of each) {
      if (f) found.push(f);
    }
    return found;
  }

  /** A search's next lot from MangaDex, from that far into its results. */
  async function search(w: Wanted, offset: number): Promise<Lot> {
    const by = ORDER[w.sort ?? (w.q ? 'relevance' : 'popular')];
    // Relevance needs words to be relevant to.
    const field = by === 'relevance' && !w.q ? 'followedCount' : by;
    let q = w.q;
    if (q !== undefined) {
      q = askable(q);
      // Nothing left to search for, as "<>" leaves: no title goes by that.
      if (!q) return { found: [], next: null };
    }
    // A search by name asks every kind: one of a kind not asked still tells another site's copy of
    // it its kind, and goes after (index.ts, kinded). One for a series' copies finds those of no known
    // kind too: a comic, first published in another language. Browse's lists keep to the known kinds
    // asked (wantedKind).
    let kinds = w.kinds;
    if (q) kinds = [...MANGA_KINDS];
    else if (w.names) kinds = MANGA_KINDS.filter((k) => k === 'comics' || w.kinds.includes(k));
    const ask: Ask = { q, lang: w.lang, field, adult: w.adult, adultOnly: w.adultOnly, doujinshi: w.doujinshi, kinds };
    // Doujinshi are left out of a search by name, but for one whose whole name it is (wantedSide).
    let sides: Promise<Found[]> = Promise.resolve([]);
    if (q && offset === 0 && !w.doujinshi && !w.names) sides = sideWorks({ ...ask, sideOnly: true }, w);
    const started = Date.now();
    const found: Found[] = [];
    let failed: unknown = null;
    let total = 0;
    let at = offset;
    let enough = ENOUGH;
    if (w.q) enough = 1;
    for (let lot = 0; lot < LOTS; lot++) {
      const listed = await list(ask, at);
      total = listed.total;
      at += MANGA_PAGE;
      // Looking for one series' copies, only those of its name are checked.
      const named = listed.data.filter((m) => wantedName(namesOf(m), w));
      const each = await Promise.all(
        named.map((m) =>
          foundOf(m, w.lang).catch((e) => {
            failed = e;
            return null;
          }),
        ),
      );
      for (const f of each) {
        if (f) found.push(f);
      }
      if (found.length >= enough || failed || at >= total) break;
      // Looking for one series' copies, a lot without them is no reason to look further.
      if (w.names) break;
      if (Date.now() - started > BUDGET) break;
    }
    found.push(...(await sides));
    // Nothing found, and some couldn't be checked (MangaDex busy, say): that, not an empty lot.
    if (found.length === 0 && failed) throw failed;
    let next: string | null = String(at);
    if (at >= total || at > MANGA_LAST_OFFSET) next = null;
    return { found, next };
  }

  return {
    place(w) {
      return { key: 'md', name: 'MangaDex', lot: (at) => search(w, Number(at)) };
    },

    async series(id, adult) {
      const m = await allowed(id);
      if (!adult && ADULT_RATINGS.includes(m.attributes.contentRating ?? 'safe')) throw adultOnly();
      return details(m);
    },

    async chapters(id, lang) {
      await allowed(id);
      return feed(id, lang);
    },

    async pages(chapterId) {
      await allowChapter(chapterId);
      const home = await atHome(chapterId, false);
      return home.chapter.data.length;
    },

    async page(chapterId, n, saver, quiet = false) {
      await allowChapter(chapterId);
      return disk.keep(`page:${chapterId}:${saver ? 's' : 'd'}:${n}`, async () => {
        if (!saver && opts.pooled) {
          const kept = await opts.pooled(chapterId, n);
          if (kept) return kept;
        }
        const from = async (fresh: boolean) => {
          const home = await atHome(chapterId, fresh);
          const files = saver ? home.chapter.dataSaver : home.chapter.data;
          if (!(n < files.length)) throw notFound();
          const url = `${home.baseUrl}/${saver ? 'data-saver' : 'data'}/${home.chapter.hash}/${files[n]}`;
          return picture(url, !home.baseUrl.startsWith(UPLOADS));
        };
        try {
          return await from(false);
        } catch (e) {
          if (e instanceof ApiError && e.code !== 'manga_unreachable') throw e;
          // Its server stopped answering, or the address expired: MangaDex gives another.
          return from(true);
        }
      }, quiet);
    },

    async cover(mangaId, file, size, early) {
      await allowed(mangaId);
      // Both widths are made from MangaDex's 512 (covers.ts): one fetch, and a 256 as sharp as its own.
      const original = () => picture(`${UPLOADS}/covers/${mangaId}/${file}.512.jpg`, false);
      return opts.covers.get(`md:${mangaId}:${file}`, mangaId, Number(size) as CoverWidth, original, early);
    },

    async warm() {
      if (warming) return;
      warming = true;
      // In English with nothing else on, as Browse first opens. One call at a time, so a reader's
      // waits at most one turn behind it.
      const started = Date.now();
      try {
        for (const field of [ORDER.popular, ORDER.latest]) {
          for (let at = 0; at < WARM; at += MANGA_PAGE) {
            // As Browse asks: the known kinds, its lists having none of no known kind (wantedKind).
            const found = await list({ lang: 'en', field, adult: false, doujinshi: false, kinds: [...KNOWN_KINDS] }, at);
            for (const m of found.data) await readableCard(m, 'en');
          }
        }
        log.debug({ ms: Date.now() - started }, 'checked the first screens ahead');
      } catch (err) {
        log.warn({ err }, 'checking the first screens ahead stopped');
      } finally {
        warming = false;
      }
    },
  };
}
