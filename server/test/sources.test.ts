import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import sharp from 'sharp';
import { GONE_SOURCES, MOST_OFF_LENGTH, namesIn, namesOf, newLibraryKey, sameSeries, seriesName, type AniCard, type MangaFound, type MangaKind } from '@breader/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeApp } from '../src/app.ts';
import type { ReaderSources } from '../src/extensions/sources.ts';
import { archiveTo, MemoryStore, type Store } from '../src/lib/cache.ts';
import { find, namedLike, rank, wantedName, type Found, type Place } from '../src/manga/find.ts';
import { makeManga, type MangaOptions } from '../src/manga/index.ts';
import { makeShelf } from '../src/manga/shelf.ts';
import { chapterId, chapterTitle, movedIn, seriesId, suwayomiAddress, tidy } from '../src/manga/suwayomi.ts';
import type { Uploads } from '../src/manga/uploads.ts';
import { browser, deps } from './helpers.ts';
import { jpeg } from './pool-fakes.ts';

/*
 * One search across MangaDex and Breader's Suwayomi sources, each a server of our own answering
 * as the real one does, so what a search shows, in what order, and how it reads
 * a series from each can be checked.
 */

const png = (n: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, n]);

/** The start of a PNG this wide, 1600 tall, as a page whose size can be read. */
function pageOf(width: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, width);
  new DataView(b.buffer).setUint32(20, 1600);
  return b;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const MIN = 60_000;
const HOUR = 60 * MIN;

/** MangaDex with these series, each ended with its three chapters all here, first published in Japanese unless said. */
function fakeDex(titles: string[], originals: Record<string, string>) {
  const uuid = (n: number) => `e0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const data = titles.map((title, i) => ({
    id: uuid(i + 1),
    type: 'manga',
    attributes: { title: { en: title }, altTitles: [], status: 'completed', lastChapter: '3', contentRating: 'safe', tags: [], availableTranslatedLanguages: ['en'], originalLanguage: originals[title] ?? 'ja', latestUploadedChapter: 'up' },
    relationships: [],
  }));
  const chapters = [1, 2, 3].map((n) => ({
    id: `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    type: 'chapter',
    attributes: { chapter: String(n), volume: null, title: null, externalUrl: null, publishAt: '2023-01-01T00:00:00+00:00', readableAt: '2023-01-01T00:00:00+00:00', pages: 3 },
    relationships: [],
  }));
  return (url: URL) => {
    const path = url.pathname;
    if (path === '/manga/tag') return json({ result: 'ok', data: [] });
    if (path === '/manga') {
      const offset = Number(url.searchParams.get('offset'));
      const limit = Number(url.searchParams.get('limit'));
      const only = url.searchParams.getAll('originalLanguage[]');
      const not = url.searchParams.getAll('excludedOriginalLanguage[]');
      let list = data;
      // None of these are doujinshi.
      if (url.searchParams.has('includedTags[]')) list = [];
      if (only.length > 0) list = list.filter((m) => only.includes(m.attributes.originalLanguage));
      list = list.filter((m) => !not.includes(m.attributes.originalLanguage));
      return json({ result: 'ok', data: list.slice(offset, offset + limit), total: list.length, limit, offset });
    }
    if (/\/feed$/.test(path)) return json({ result: 'ok', data: chapters, total: 3, limit: 500, offset: 0 });
    if (/\/aggregate$/.test(path)) {
      const all = { '1': { chapter: '1' }, '2': { chapter: '2' }, '3': { chapter: '3' } };
      return json({ result: 'ok', volumes: { none: { chapters: all } } });
    }
    return json({ result: 'error' }, 404);
  };
}

/** A fake series' id: its source's (Asura Scans', 11, unless said), and its address there. */
const sid = (id: number, source = '11') => seriesId(source, `/series/${id}`);
/** One of its chapters' ids, by the number Suwayomi has it by. */
const cid = (series: number, chapter: number, source = '11') => chapterId(sid(series, source), `/chapter/${chapter}`);

/** The series in a backup the server sent Suwayomi to take in (manga/suwayomi.ts backupOf). */
function readBackup(data: Uint8Array): { source: string; url: string } {
  const bytes = gunzipSync(data);
  let at = 0;
  const varint = () => {
    let n = 0n;
    let shift = 0n;
    for (;;) {
      const b = bytes[at];
      at += 1;
      n |= BigInt(b & 127) << shift;
      shift += 7n;
      if (b < 128) return n;
    }
  };
  // Backup.backupManga[0], a message inside: its source (field 1), then its url (field 2).
  expect(varint()).toBe(BigInt((1 << 3) | 2));
  varint();
  expect(varint()).toBe(BigInt(1 << 3));
  const source = String(varint());
  expect(varint()).toBe(BigInt((2 << 3) | 2));
  const length = Number(varint());
  const url = bytes.subarray(at, at + length).toString('utf8');
  return { source, url };
}

interface SwSeries {
  id: number;
  source: string;
  title: string;
  status?: string;
  genre?: string[];
  /** Its chapters' numbers: 1, 2 and 3 when left out. */
  chapters?: number[];
  /** Its chapters as named by its site, each with the number Suwayomi read off it. */
  named?: Array<{ name: string; n: number }>;
  /** Its uploads instead, each by a group, its pages this wide. at: its place among the addresses, when not its place in the list. */
  uploads?: Array<{ n: number; by: string; width: number; at?: number }>;
  /**
   * Its site gives every chapter another address now, and has these uploads. Suwayomi has them in
   * place of those it had once it fetches them; until then its extension says to refresh.
   */
  now?: SwSeries['uploads'];
  /** How many times its chapters got other addresses, as Suwayomi has them. */
  moves?: number;
  /** What `moves` is after the next one, when not one more: 0 is back to the addresses they first had. */
  movesTo?: number;
  /** What its site says of it, for the kind guess: a writer and a few words when left out. */
  said?: { author: string | null; artist: string | null; description: string };
  /** Its pages as real pictures: a colour strip much taller than wide. */
  tall?: boolean;
}

/** Suwayomi with a few sources, answering GraphQL as it does. */
function fakeSuwayomi() {
  const state = {
    sources: [
      { id: '0', name: 'Local source', lang: 'localsourcelang', isNsfw: false, supportsLatest: true },
      { id: '11', name: 'Asura Scans', lang: 'en', isNsfw: false, supportsLatest: true },
      { id: '22', name: 'Manga Demon', lang: 'en', isNsfw: false, supportsLatest: false },
      { id: '33', name: 'Flame Comics', lang: 'en', isNsfw: false, supportsLatest: true },
      { id: '44', name: 'Late Night', lang: 'en', isNsfw: true, supportsLatest: true },
      { id: '55', name: 'Leitura', lang: 'pt-BR', isNsfw: false, supportsLatest: true },
    ],
    series: [] as SwSeries[],
    /** The extension each source is from, by its id: none said when left out. */
    pkgs: new Map<string, string>(),
    /** Sources whose searches fail, as Flame Comics' did. */
    broken: new Set<string>(),
    /** Sources whose site says to slow down. */
    slowDown: new Set<string>(),
    /** Sources whose search turns up everything they have, whatever was asked, as some sites' do. */
    loose: new Set<string>(),
    /** Sources whose site takes this long (ms) over every call. */
    lag: new Map<string, number>(),
    /** Suwayomi itself not answering: a gateway's 502 for it. */
    down: false,
    /** Suwayomi's own address refused, or cut off, as while it restarts. */
    refused: false,
    /** Every picture taking longer than it's waited for. */
    slowPictures: false,
    /** Every picture answered 503, whatever its site is up to. */
    noPictures: false,
    /** Series whose pictures the site won't send, by id: Suwayomi answers 503, as Atsumaru's did. */
    deadPictures: new Set<number>(),
    perPage: 20,
    /**
     * Whether Suwayomi has every series and chapter already. Without, only those it found, by a
     * list or a series' chapters, or took in from a backup.
     */
    hasAll: true,
    has: new Set<number>(),
    hasChaptersOf: new Set<number>(),
    /**
     * The number Suwayomi has a series by, when not its id: a Suwayomi that starts afresh numbers
     * its series again (Azure's). Its chapters' numbers follow; addresses never change.
     */
    local: new Map<number, number>(),
    /** How many times the source list was asked for. */
    sourceLists: 0,
  };
  const calls: Array<{ op: string; source?: string; type?: string; page?: number }> = [];
  const refuse = (message: string) => ({ data: null, errors: [{ message: `Exception while fetching data (/x) : ${message}\r\n\r\njava.lang.Exception: ${message}\n\tat somewhere` }] });
  const localOf = (s: SwSeries) => state.local.get(s.id) ?? s.id;
  const seriesById = (local: number) => state.series.find((s) => localOf(s) === local);
  const sourceById = (id: string) => state.sources.find((s) => s.id === id)!;
  const urlOf = (s: SwSeries) => `/series/${s.id}`;
  /** A series' chapters, by the numbers Suwayomi has them by, and their addresses. */
  const chaptersOf = (s: SwSeries) => {
    let numbers = s.chapters ?? [1, 2, 3];
    if (s.uploads) numbers = s.uploads.map((u) => u.n);
    const from = (s.moves ?? 0) * 100;
    return numbers.map((n, i) => {
      const at = from + (s.uploads?.[i].at ?? i);
      return { id: localOf(s) * 1000 + at, url: `/chapter/${s.id * 1000 + at}`, n, i };
    });
  };
  /** A chapter's name and scanlator. */
  const saidOf = (s: SwSeries, c: { n: number; i: number }) => {
    let scanlator: string | null = null;
    if (s.uploads) scanlator = s.uploads[c.i].by;
    else if (c.i === 0) scanlator = 'Some Scans';
    return { name: s.named?.[c.i].name ?? `Chapter ${c.n}`, chapterNumber: c.n, scanlator };
  };
  let restored = 'SUCCESS';

  function graphql(query: string, v: Record<string, any>) {
    if (query.includes('sources {')) {
      state.sourceLists++;
      const nodes = state.sources.map((src) => {
        const pkg = state.pkgs.get(src.id);
        if (pkg === undefined) return { ...src, extension: null };
        return { ...src, extension: { pkgName: pkg } };
      });
      return { data: { sources: { nodes } } };
    }
    if (query.includes('mangas(condition') && v.id !== undefined) {
      const s = seriesById(v.id);
      if (!s) return { data: { mangas: { nodes: [] } } };
      return { data: { mangas: { nodes: [{ url: urlOf(s), sourceId: s.source }] } } };
    }
    if (query.includes('chapters(condition') && v.id !== undefined) {
      const s = seriesById(Math.floor(v.id / 1000));
      const c = s && chaptersOf(s).find((x) => x.id === v.id);
      if (!s || !c) return { data: { chapters: { nodes: [] } } };
      return { data: { chapters: { nodes: [{ url: c.url, mangaId: localOf(s) }] } } };
    }
    if (query.includes('mangas(condition')) {
      const s = state.series.find((x) => x.source === v.source && urlOf(x) === v.url);
      if (!s || (!state.hasAll && !state.has.has(localOf(s)))) return { data: { mangas: { nodes: [] } } };
      return { data: { mangas: { nodes: [{ id: localOf(s) }] } } };
    }
    if (query.includes('chapters(condition')) {
      const s = seriesById(v.series)!;
      if (!state.hasAll && !state.hasChaptersOf.has(localOf(s))) return { data: { chapters: { nodes: [] } } };
      if (v.url === undefined) {
        const had = chaptersOf(s).map((c) => ({ url: c.url, ...saidOf(s, c) }));
        return { data: { chapters: { nodes: had } } };
      }
      const nodes = chaptersOf(s).filter((c) => c.url === v.url).map((c) => ({ id: c.id }));
      return { data: { chapters: { nodes } } };
    }
    if (query.includes('restoreStatus')) return { data: { restoreStatus: { state: restored } } };
    if (query.includes('updateManga')) {
      calls.push({ op: 'out' });
      return { data: { updateManga: { manga: { id: v.id } } } };
    }
    if (query.includes('fetchSourceManga')) {
      const { source, type, page } = v.input;
      calls.push({ op: 'search', source, type, page });
      if (state.broken.has(source)) return refuse('Failed to find buildId');
      if (state.slowDown.has(source)) return refuse('HTTP error 429');
      let list = state.series.filter((s) => s.source === source);
      if (type === 'SEARCH' && !state.loose.has(source)) list = list.filter((s) => s.title.toLowerCase().includes(String(v.input.query).toLowerCase()));
      const from = (page - 1) * state.perPage;
      const mangas = list.slice(from, from + state.perPage).map((s) => ({ id: localOf(s), title: s.title, url: urlOf(s) }));
      for (const m of mangas) state.has.add(m.id);
      return { data: { fetchSourceManga: { hasNextPage: from + state.perPage < list.length, mangas } } };
    }
    if (query.includes('fetchManga')) {
      const s = seriesById(v.id);
      calls.push({ op: 'series' });
      if (!s) return refuse('Collection is empty.');
      const src = sourceById(s.source);
      // One given no genres is a manga, as most sites say: one of no known kind never shows in Browse's lists.
      const manga = { id: localOf(s), title: s.title, url: urlOf(s), status: s.status ?? 'ONGOING', genre: s.genre ?? ['Manga'], author: s.said ? s.said.author : 'Writer, Drawer', artist: s.said ? s.said.artist : 'Drawer', description: s.said ? s.said.description : 'What it is.\r\n\r\n\r\nMore.', realUrl: 'https://example.com/s', source: { id: src.id, name: src.name, isNsfw: src.isNsfw } };
      return { data: { fetchManga: { manga } } };
    }
    if (query.includes('fetchChapters')) {
      const s = seriesById(v.mangaId ?? v.id)!;
      calls.push({ op: 'chapters' });
      state.hasChaptersOf.add(localOf(s));
      if (s.now) {
        s.uploads = s.now;
        s.moves = (s.moves ?? 0) + 1;
        if (s.movesTo !== undefined) s.moves = s.movesTo;
        delete s.now;
      }
      const chapters = chaptersOf(s).map((c) => ({ id: c.id, url: c.url, ...saidOf(s, c), uploadDate: '1700000000000', sourceOrder: c.i + 1 }));
      return { data: { fetchChapters: { chapters } } };
    }
    if (query.includes('fetchChapterPages')) {
      calls.push({ op: 'pages' });
      const manga = Math.floor(v.id / 1000);
      if (seriesById(manga)?.now) return refuse('Refresh manga');
      return { data: { fetchChapterPages: { pages: [0, 1, 2].map((p) => `/api/v1/manga/${manga}/chapter/${v.id}/page/${p}`) } } };
    }
    return refuse('Unknown query');
  }

  /** The source a call asks of its site, if it asks one. */
  function sourceOfCall(query: string, v: Record<string, any>): string | null {
    if (query.includes('fetchSourceManga')) return v.input.source;
    if (query.includes('fetchManga') || query.includes('fetchChapters')) {
      const s = seriesById(v.id ?? v.mangaId);
      if (s) return s.source;
    }
    return null;
  }

  async function answer(url: URL, init: RequestInit) {
    if (state.slowPictures && url.pathname.includes('/page/')) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    if (state.refused) throw new TypeError('fetch failed');
    if (state.down) return new Response('Bad Gateway', { status: 502 });
    // A backup to take a series in from: it's taken in when its site has it.
    if (url.pathname === '/api/graphql' && init.body instanceof FormData) {
      calls.push({ op: 'restore' });
      const file = init.body.get('0') as Blob;
      const { source, url: address } = readBackup(new Uint8Array(await file.arrayBuffer()));
      const s = state.series.find((x) => x.source === source && urlOf(x) === address);
      restored = 'FAILURE';
      if (s) {
        state.has.add(localOf(s));
        restored = 'SUCCESS';
      }
      return json({ data: { restoreBackup: { id: '1' } } });
    }
    if (url.pathname === '/api/graphql') {
      const body = JSON.parse(String(init.body));
      const source = sourceOfCall(body.query, body.variables);
      let lag = 0;
      if (source) lag = state.lag.get(source) ?? 0;
      if (lag > 0) await new Promise((done) => setTimeout(done, lag));
      return json(graphql(body.query, body.variables));
    }
    let m = /^\/api\/v1\/manga\/(\d+)\/thumbnail$/.exec(url.pathname);
    if (m) {
      calls.push({ op: 'thumbnail', source: String(seriesById(Number(m[1]))?.id) });
      return new Response(png(9));
    }
    m = /^\/api\/v1\/manga\/(\d+)\/chapter\/(\d+)\/page\/(\d+)$/.exec(url.pathname);
    if (m) {
      const s = seriesById(Number(m[1]));
      calls.push({ op: 'picture', source: String(s?.id) });
      if (state.noPictures || (s && state.deadPictures.has(s.id))) return new Response('Service Unavailable', { status: 503 });
      // Its site won't say where the picture is by the old address.
      if (s?.now) return new Response('Service Unavailable', { status: 503 });
      // A chapter Suwayomi no longer has.
      if (s && !chaptersOf(s).some((c) => c.id === Number(m![2]))) return new Response('Service Unavailable', { status: 503 });
      const upload = s && s.uploads?.[(Number(m[2]) - localOf(s) * 1000) % 100];
      if (upload) return new Response(pageOf(upload.width));
      if (s?.tall) return new Response(await sharp({ create: { width: 80, height: 1200, channels: 3, background: { r: 200, g: 40, b: 40 } } }).png().toBuffer());
      return new Response(png(Number(m[3])));
    }
    return new Response('nope', { status: 404 });
  }
  return { state, calls, answer };
}

async function setup(dexTitles: string[] = [], store?: Store, originals: Record<string, string> = {}, browseWithin?: number, more: Partial<MangaOptions> = {}, uploads: Uploads | null = null) {
  const sw = fakeSuwayomi();
  const dex = fakeDex(dexTitles, originals);
  const dexCalls: URL[] = [];
  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.host === 'api.mangadex.org') {
      dexCalls.push(url);
      return dex(url);
    }
    if (url.host === 'suwayomi.test') return sw.answer(url, init);
    return new Response('no such host', { status: 502 });
  }) as typeof globalThis.fetch;
  const dir = await mkdtemp(join(tmpdir(), 'breader-sources-'));
  const manga = makeManga({
    dir,
    cacheBytes: 64 * 1024 * 1024,
    fetch,
    pace: { api: [1000, 1000], home: [1000, 1000] },
    store,
    suwayomi: 'http://suwayomi.test/',
    browseWithin,
    ...more,
  });
  const app = makeApp({ ...deps, manga, uploads });
  const b = browser(undefined, app);
  const r = await b.post('/v1/libraries', { libraryId: crypto.randomUUID(), key: newLibraryKey() });
  expect(r.status).toBe(201);
  return { sw, dexCalls, app, b, manga };
}

const shown = (body: { items: MangaFound[] }) => body.items.map((x) => `${x.source}: ${x.card.title}`);

describe('one search everywhere', () => {
  it('shows the same series once for each place that has it, side by side, the one searched for first', async () => {
    const { b, sw } = await setup(['Omniscient Reader’s Viewpoint', 'Omniscient Reader Fan Club']);
    sw.state.series = [
      // One whose site doesn't say its kind: a search by name shows it all the same.
      { id: 1, source: '11', title: 'Omniscient Reader’s Viewpoint', genre: [] },
      { id: 2, source: '22', title: 'Omniscient' },
      { id: 3, source: '22', title: "Omniscient Reader's Viewpoint" },
    ];
    const r = await b.get('/v1/manga/search?q=omniscient&lang=en');
    expect(r.status).toBe(200);
    expect(shown(r.body)).toEqual([
      'Manga Demon: Omniscient',
      'Asura Scans: Omniscient Reader’s Viewpoint',
      'MangaDex: Omniscient Reader’s Viewpoint',
      "Manga Demon: Omniscient Reader's Viewpoint",
      'MangaDex: Omniscient Reader Fan Club',
    ]);
    const kinds = r.body.items.map((x: MangaFound) => x.kind);
    expect(kinds).toEqual(['source', 'source', 'mangadex', 'source', 'mangadex']);
    // Its site never says its kind: MangaDex's copy of it does.
    expect(r.body.items[1].card).toEqual({ id: sid(1), title: 'Omniscient Reader’s Viewpoint', cover: `/v1/manga/source/${sid(1)}/cover`, status: 'ongoing', readIn: 'en', adult: false, side: false, kind: 'manga' });
    expect(r.body.items[2].card.kind).toBe('manga');
    // Every place had nothing more.
    expect(r.body.next).toBeNull();
    // Every source in English, Late Night's too, as its series are judged one by one.
    expect(sw.calls.filter((c) => c.op === 'search').map((c) => c.source)).toEqual(['11', '33', '44', '22']);
    expect(sw.calls.filter((c) => c.op === 'search').map((c) => c.type)).toEqual(['SEARCH', 'SEARCH', 'SEARCH', 'SEARCH']);
  });

  it('goes on without a source that fails, and answers an empty lot when the rest found nothing', async () => {
    const { b, sw } = await setup();
    sw.state.series = [{ id: 1, source: '11', title: 'Solo Leveling' }];
    sw.state.broken.add('33');
    const r = await b.get('/v1/manga/search?q=solo&lang=en');
    expect(r.status).toBe(200);
    expect(shown(r.body)).toEqual(['Asura Scans: Solo Leveling']);

    sw.state.broken = new Set(['11', '22', '33']);
    const none = await b.get('/v1/manga/search?q=none&lang=en');
    // MangaDex answered, with nothing: an empty lot, not an error, but short of the sources that failed.
    expect(none.status).toBe(200);
    expect(none.body).toEqual({ items: [], next: null, short: true });
  });

  it('says a search is short while Suwayomi lists no sites yet, as it starts, and keeps no such list', async () => {
    const { b, sw } = await setup();
    const all = sw.state.sources;
    sw.state.sources = all.filter((x) => x.id === '0');
    sw.state.series = [{ id: 1, source: '11', title: 'Solo Leveling' }];
    const early = await b.get('/v1/manga/search?q=solo&lang=en');
    expect(early.status).toBe(200);
    expect(early.body).toEqual({ items: [], next: null, short: true });
    sw.state.sources = all;
    const ready = await b.get('/v1/manga/search?q=solo%20leveling&lang=en');
    expect(shown(ready.body)).toEqual(['Asura Scans: Solo Leveling']);
  });

  it('shows from a source only series every chapter of it has, an ongoing one lacking at most its newest two', async () => {
    const { b, sw } = await setup();
    sw.state.series = [
      { id: 1, source: '11', title: 'All here', chapters: [1, 2, 3, 4, 5] },
      { id: 2, source: '11', title: 'A gap', chapters: [1, 2, 4, 5, 6] },
      { id: 3, source: '11', title: 'A gap near the newest', chapters: [1, 2, 3, 5] },
      { id: 4, source: '11', title: 'Ended with a gap', status: 'COMPLETED', chapters: [1, 2, 3, 5] },
      { id: 5, source: '11', title: 'No chapters', chapters: [] },
      { id: 6, source: '11', title: 'In parts', status: 'COMPLETED', chapters: [0, 1, 2.1, 2.2, 3] },
    ];
    const r = await b.get('/v1/manga/search?lang=en');
    expect(shown(r.body)).toEqual(['Asura Scans: All here', 'Asura Scans: A gap near the newest', 'Asura Scans: In parts']);
  });

  it('keeps 18+ out unless asked, by each series’ own genres, loli and shota always, and doujinshi and anthologies unless asked, after the rest', async () => {
    const { b, sw } = await setup();
    sw.state.series = [
      { id: 1, source: '11', title: 'Plain' },
      { id: 2, source: '11', title: 'Spicy', genre: ['Manga', 'Hentai'] },
      { id: 3, source: '11', title: 'Never', genre: ['Loli'] },
      { id: 4, source: '11', title: 'Fan work', genre: ['Manga', 'Doujinshi'] },
      { id: 5, source: '11', title: 'Many hands', genre: ['Manga', 'Anthology'] },
      // A site with some series for adults isn't for adults whole.
      { id: 6, source: '44', title: 'Late show' },
      { id: 7, source: '44', title: 'After hours', genre: ['Manga', 'Romance', 'Smut'] },
      // Fans' own works, some named so but not tagged so; a DJ in capitals is a story about one.
      { id: 8, source: '11', title: 'Plain dj - Fan story' },
      { id: 9, source: '11', title: 'Plain - Sushi (Doujinshi)' },
      { id: 10, source: '11', title: 'DJ Kid' },
    ];
    const plain = await b.get('/v1/manga/search');
    expect(shown(plain.body).sort()).toEqual(['Asura Scans: DJ Kid', 'Asura Scans: Plain', 'Late Night: Late show']);
    const adult = await b.get('/v1/manga/search?adult=1');
    expect(shown(adult.body).sort()).toEqual(['Asura Scans: DJ Kid', 'Asura Scans: Plain', 'Asura Scans: Spicy', 'Late Night: After hours', 'Late Night: Late show']);
    const marked = adult.body.items.filter((x: MangaFound) => x.kind === 'source' && x.card.adult);
    expect(shown({ items: marked }).sort()).toEqual(['Asura Scans: Spicy', 'Late Night: After hours']);
    const side = await b.get('/v1/manga/search?doujinshi=1');
    expect(shown(side.body)).toEqual([
      'Asura Scans: Plain',
      'Late Night: Late show',
      'Asura Scans: DJ Kid',
      'Asura Scans: Fan work',
      'Asura Scans: Many hands',
      'Asura Scans: Plain dj - Fan story',
      'Asura Scans: Plain - Sushi (Doujinshi)',
    ]);
    expect(side.body.items.map((x: MangaFound) => x.card.side)).toEqual([false, false, false, true, true, true, true]);
  });

  it('shows a doujinshi in a search by name only for its whole name over 90% right, after the originals', async () => {
    const { b, sw } = await setup();
    sw.state.series = [
      { id: 1, source: '11', title: 'Plain' },
      { id: 4, source: '11', title: 'Plain Fan Work', genre: ['Doujinshi'] },
      { id: 8, source: '11', title: 'Plain dj - Fan story' },
      { id: 6, source: '44', title: 'Plain Fan Work Club' },
    ];
    const loose = await b.get('/v1/manga/search?q=plain');
    expect(shown(loose.body)).toEqual(['Asura Scans: Plain', 'Late Night: Plain Fan Work Club']);
    const part = await b.get(`/v1/manga/search?q=${encodeURIComponent('plain fan')}`);
    expect(shown(part.body)).toEqual(['Late Night: Plain Fan Work Club']);
    // The original going by it first, though the doujinshi is the one named whole.
    const whole = await b.get(`/v1/manga/search?q=${encodeURIComponent('plain fan work')}`);
    expect(shown(whole.body)).toEqual(['Late Night: Plain Fan Work Club', 'Asura Scans: Plain Fan Work']);
    expect(whole.body.items.map((x: MangaFound) => x.card.side)).toEqual([false, true]);
    // Its name as readers type it, without what says it's a doujinshi (a site whose search takes any word).
    sw.state.loose.add('11');
    const tagged = await b.get(`/v1/manga/search?q=${encodeURIComponent('plain fan story')}`);
    expect(shown(tagged.body)).toEqual(['Asura Scans: Plain dj - Fan story']);
  });

  it('shows only the kinds asked, by a series’ genres or first language, and one of no known kind (a comic too) in any search by name, never in a list', async () => {
    // Every title has what's searched for in it: a search by name shows only those.
    const { b, sw, dexCalls } = await setup(['Dex Source Manga', 'Dex Source Manhwa', 'Dex Source Comic'], undefined, { 'Dex Source Manhwa': 'ko', 'Dex Source Comic': 'en' });
    sw.state.series = [
      { id: 1, source: '11', title: 'Source Manga', genre: ['Manga', 'Action'] },
      { id: 2, source: '11', title: 'Source Manhwa', genre: ['Action', 'Manwha'] },
      { id: 3, source: '11', title: 'Source Manhua', genre: ['Manhua'] },
      { id: 4, source: '11', title: 'Source Untyped', genre: ['Action'] },
      { id: 5, source: '11', title: 'Source Western', genre: ['Comic'] },
    ];
    const kinds = (body: { items: MangaFound[] }) => body.items.map((x) => `${x.card.title}: ${x.card.kind}`).sort();
    const unknown = ['Dex Source Comic: comics', 'Source Untyped: null', 'Source Western: comics'];
    const all = await b.get('/v1/manga/search?q=source');
    expect(kinds(all.body)).toEqual([
      'Dex Source Comic: comics',
      'Dex Source Manga: manga',
      'Dex Source Manhwa: manhwa',
      'Source Manga: manga',
      'Source Manhua: manhua',
      'Source Manhwa: manhwa',
      'Source Untyped: null',
      'Source Western: comics',
    ]);
    // The known kinds asked, and every one of no known kind.
    const some = await b.get('/v1/manga/search?q=source&kinds=manhwa,manga');
    expect(kinds(some.body)).toEqual(['Dex Source Manga: manga', 'Dex Source Manhwa: manhwa', 'Source Manga: manga', 'Source Manhwa: manhwa', ...unknown].sort());
    // Comics alone, as an old tab may ask: every kind.
    const comics = await b.get('/v1/manga/search?q=source&kinds=comics');
    expect(kinds(comics.body)).toEqual(kinds(all.body));
    // MangaDex is asked by name for every kind, whatever kinds are asked: one answer, kept. Its
    // doujinshi asked for apart aren't these.
    const lists = dexCalls.filter((u) => u.pathname === '/manga' && !u.searchParams.has('includedTags[]'));
    expect(lists).toHaveLength(1);
    expect(lists[0].searchParams.has('originalLanguage[]')).toBe(false);
    expect(lists[0].searchParams.has('excludedOriginalLanguage[]')).toBe(false);
    expect((await b.get('/v1/manga/search?kinds=books')).status).toBe(400);
    // Browse's lists: the known kinds alone.
    const listed = await b.get('/v1/manga/search');
    expect(kinds(listed.body)).toEqual(['Source Manga: manga', 'Source Manhua: manhua', 'Source Manhwa: manhwa']);
  });

  it('gives a series whose site never says its kind the kind another copy of it says, and leaves it out when that kind isn’t asked', async () => {
    const { b, sw } = await setup(['Quiet Blade'], undefined, { 'Quiet Blade': 'ko' });
    sw.state.series = [
      { id: 1, source: '11', title: 'Quiet Blade', genre: ['Action'] },
      { id: 2, source: '22', title: 'Quiet Lone', genre: ['Action'] },
      { id: 3, source: '33', title: 'Quiet Strip', genre: ['Manhwa'] },
      { id: 4, source: '22', title: 'Quiet Strip', genre: ['Action'] },
    ];
    const kinds = (body: { items: MangaFound[] }) => body.items.map((x) => `${x.source}: ${x.card.title}: ${x.card.kind}`).sort();
    const all = await b.get('/v1/manga/search?q=quiet');
    expect(kinds(all.body)).toEqual([
      'Asura Scans: Quiet Blade: manhwa',
      'Flame Comics: Quiet Strip: manhwa',
      'Manga Demon: Quiet Lone: null',
      'Manga Demon: Quiet Strip: manhwa',
      'MangaDex: Quiet Blade: manhwa',
    ]);
    // Known now, a manhwa isn't a manga: one still of no known kind shows in any search by name.
    const manga = await b.get('/v1/manga/search?q=quiet&kinds=manga');
    expect(kinds(manga.body)).toEqual(['Manga Demon: Quiet Lone: null']);
  });

  it('gives a series whose site never says its kind the kind the walk saved it with, or saved its whole name with', async () => {
    const shelfDir = await mkdtemp(join(tmpdir(), 'breader-kinds-'));
    const shelf = makeShelf(join(shelfDir, 'shelf.jsonl'));
    const { b, sw } = await setup([], undefined, {}, undefined, { saved: shelf });
    sw.state.series = [
      { id: 1, source: '11', title: 'Quiet Blade', genre: ['Action'] },
      { id: 2, source: '22', title: 'Quiet Lone', genre: ['Action'] },
      { id: 3, source: '22', title: 'Quiet Unsaved', genre: ['Action'] },
    ];
    const ani = (id: number, title: string, kind: MangaKind): AniCard => ({ id, title, names: [title], cover: true, kind, format: 'Manga', status: 'ongoing', year: 2020, adult: false });
    const copy = (id: string, title: string, kind: MangaKind | null) =>
      ({ kind: 'source', source: 'Asura Scans', card: { id, title, cover: null, status: null, adult: false, side: false, kind }, keys: [], stems: [], people: [], edition: null }) as unknown as MangaFound;
    // Saved by other names, with another site's copy that says its kind: only its copy tells.
    await shelf.add({ found: [copy(sid(1), 'Silent Edge', null), copy('sw:9:1', 'Silent Edge', 'manhwa')] });
    await shelf.add({ al: ani(2, 'Quiet Lone', 'manhua') });
    const r = await b.get('/v1/manga/search?q=quiet');
    const kinds = r.body.items.map((x: MangaFound) => `${x.card.title}: ${x.card.kind}`).sort();
    expect(kinds).toEqual(['Quiet Blade: manhwa', 'Quiet Lone: manhua', 'Quiet Unsaved: null']);
    await rm(shelfDir, { recursive: true, force: true });
  });

  it('guesses how a series of no known kind reads by what its site says and, behind the search, by its pages', async () => {
    const { b, sw } = await setup([], undefined, {}, undefined, { lookAtPages: true });
    sw.state.series = [
      {
        id: 1,
        source: '11',
        title: 'Return of the Mount Hua Sect',
        genre: ['Action', 'Martial Arts', 'Full Color', 'Long Strip'],
        said: { author: 'Biga', artist: 'LICO', description: 'The 13th disciple of the Mount Hua Sect, the Plum Blossom Sword Saint, returns in the body of a beggar.' },
      },
      {
        id: 2,
        source: '22',
        title: 'Tensei shitara Slime Datta Ken',
        genre: ['Isekai', 'Shounen', 'Fantasy'],
        said: { author: 'Fuse', artist: 'Kawakami Taiki', description: 'A salaryman is stabbed and reborn in another world as a slime.' },
      },
      // Nothing said that leans either way, and pages much taller than wide.
      { id: 3, source: '22', title: 'Quiet Untitled', genre: ['Action'], said: { author: null, artist: null, description: '' }, tall: true },
      { id: 4, source: '33', title: 'Quiet Western', genre: ['Comic'], tall: true },
    ];
    const card = async (q: string) => {
      const r = await b.get(`/v1/manga/search?q=${encodeURIComponent(q)}&kinds=manga`);
      expect(r.body.items).toHaveLength(1);
      return r.body.items[0].card;
    };
    // Guessed by what's said, still of no known kind: a search by name for manga alone shows both.
    expect(await card('mount hua')).toMatchObject({ kind: null, guess: 'strip' });
    expect(await card('slime')).toMatchObject({ kind: null, guess: 'manga' });
    // A comic is known to be one: never guessed at, nor its pages looked at.
    expect((await card('western')).guess).toBeUndefined();
    // Unsure by what's said: its pages are looked at behind the search, then the next has the guess.
    expect((await card('untitled')).guess).toBeUndefined();
    await expect.poll(async () => (await card('untitled')).guess, { timeout: 10_000 }).toBe('strip');
    const pictures = sw.calls.filter((c) => c.op === 'picture').map((c) => c.source);
    expect(pictures).toContain('3');
    expect(pictures).not.toContain('4');
    // Its page has it too, and the reader reads it as a strip.
    const page = await b.get(`/v1/manga/source/${sid(3, '22')}`);
    expect(page.body).toMatchObject({ kind: null, guess: 'strip' });
    // Browse's lists show only the known kinds still.
    const listed = await b.get('/v1/manga/search?kinds=manga,manhwa,manhua');
    expect(shown(listed.body)).toEqual([]);
  });

  it('gives a series page of no known kind the kind a search would know it by', async () => {
    const shelfDir = await mkdtemp(join(tmpdir(), 'breader-kinds-'));
    const shelf = makeShelf(join(shelfDir, 'shelf.jsonl'));
    const { b, sw } = await setup([], undefined, {}, undefined, { saved: shelf });
    sw.state.series = [{ id: 1, source: '11', title: 'Quiet Lone', genre: ['Action'] }];
    await shelf.add({ al: { id: 2, title: 'Quiet Lone', names: ['Quiet Lone'], cover: true, kind: 'manhua', format: 'Manga', status: 'ongoing', year: 2020, adult: false } });
    const page = await b.get(`/v1/manga/source/${sid(1)}`);
    expect(page.status).toBe(200);
    expect(page.body.kind).toBe('manhua');
    expect(page.body.guess).toBeUndefined();
    await rm(shelfDir, { recursive: true, force: true });
  });

  it('looks only in sources of the language asked, and in all of them for any', async () => {
    const { b, sw } = await setup();
    sw.state.series = [
      { id: 1, source: '11', title: 'In English' },
      { id: 2, source: '55', title: 'Em português' },
    ];
    expect(shown((await b.get('/v1/manga/search?lang=en')).body)).toEqual(['Asura Scans: In English']);
    expect(shown((await b.get('/v1/manga/search?lang=pt-br')).body)).toEqual(['Leitura: Em português']);
    expect(shown((await b.get('/v1/manga/search')).body).sort()).toEqual(['Asura Scans: In English', 'Leitura: Em português']);
    // Several at once: each one's sources, every series saying which it's in; a site's own code for one counts.
    const both = (await b.get('/v1/manga/search?lang=en,pt-BR'.toLowerCase())).body;
    expect(shown(both).sort()).toEqual(['Asura Scans: In English', 'Leitura: Em português']);
    expect(both.items.map((x: { card: { readIn?: string } }) => x.card.readIn).sort()).toEqual(['en', 'pt-br']);
    expect(shown((await b.get('/v1/manga/search?lang=ko,ja')).body)).toEqual([]);
    expect((await b.get('/v1/manga/search?lang=en,,ko')).status).toBe(400);
    // Suwayomi's own folder is never looked in.
    expect(sw.calls.filter((c) => c.op === 'search').map((c) => c.source)).not.toContain('0');
  });

  it('carries on where each place got to, and asks only those with more', async () => {
    const { b, sw, dexCalls } = await setup(['Dex 1']);
    sw.state.series = [
      ...Array.from({ length: 15 }, (_, i) => ({ id: 101 + i, source: '11', title: `Asura ${i + 1}` })),
      ...Array.from({ length: 25 }, (_, i) => ({ id: i + 1, source: '22', title: `Demon ${i + 1}` })),
    ];
    const first = await b.get('/v1/manga/search?lang=en&sort=latest');
    expect(first.body.items).toHaveLength(20);
    expect(first.body.next).toBe('sw11:1.10,sw22:1.10');
    // Manga Demon has no Latest, so its Popular instead.
    expect(sw.calls.find((c) => c.source === '11')?.type).toBe('LATEST');
    expect(sw.calls.find((c) => c.source === '22')?.type).toBe('POPULAR');

    const second = await b.get(`/v1/manga/search?lang=en&sort=latest&next=${first.body.next}`);
    expect(shown(second.body).slice(0, 3)).toEqual(['Asura Scans: Asura 11', 'Manga Demon: Demon 11', 'Asura Scans: Asura 12']);
    expect(second.body.items).toHaveLength(15);
    expect(second.body.next).toBe('sw22:2');

    const third = await b.get(`/v1/manga/search?lang=en&sort=latest&next=${second.body.next}`);
    expect(shown(third.body)).toEqual(['Manga Demon: Demon 21', 'Manga Demon: Demon 22', 'Manga Demon: Demon 23', 'Manga Demon: Demon 24', 'Manga Demon: Demon 25']);
    expect(third.body.next).toBeNull();
    // Browsing, MangaDex isn't asked beside the sources.
    expect(dexCalls).toEqual([]);
    expect(sw.calls.filter((c) => c.op === 'search' && c.source === '22').map((c) => c.page)).toEqual([1, 2]);
    expect((await b.get('/v1/manga/search?next=nope')).status).toBe(400);
  });

  it('stops a search by name at a site page with nothing going by it, as a loose site would go on for ever', async () => {
    const { b, sw } = await setup();
    sw.state.loose.add('11');
    sw.state.series = [
      { id: 1, source: '11', title: 'A Party Reignited' },
      ...Array.from({ length: 200 }, (_, i) => ({ id: 101 + i, source: '11', title: `Other ${i + 1}` })),
    ];
    const ask = (next?: string) => b.get(`/v1/manga/search?lang=en&q=Party%20Reignited${next ? `&next=${next}` : ''}`);
    const first = await ask();
    expect(shown(first.body)).toEqual(['Asura Scans: A Party Reignited']);
    expect(first.body.next).toBe('sw11:1.10');
    const second = await ask(first.body.next);
    expect(second.body.items).toEqual([]);
    expect(second.body.next).toBe('sw11:2');
    const third = await ask(second.body.next);
    expect(third.body.items).toEqual([]);
    expect(third.body.next).toBeNull();
    expect(Math.max(...sw.calls.filter((c) => c.op === 'search').map((c) => c.page ?? 0))).toBe(2);
  });

  it('leaves a source alone for a minute when its site says to slow down', async () => {
    const { b, sw } = await setup();
    sw.state.series = [{ id: 1, source: '11', title: 'Steady' }];
    sw.state.slowDown.add('22');
    expect(shown((await b.get('/v1/manga/search?q=x&lang=en')).body)).toEqual([]);
    expect(shown((await b.get('/v1/manga/search?q=st&lang=en')).body)).toEqual(['Asura Scans: Steady']);
    expect(sw.calls.filter((c) => c.source === '22')).toHaveLength(1);
  });

  it('keeps what a source said as long as its kind keeps', async () => {
    const keys = new Map<string, number>();
    const store: Store = {
      async get() {
        return undefined;
      },
      async set(key, _value, ttl) {
        keys.set(key, ttl);
      },
    };
    const { b, sw } = await setup([], store);
    sw.state.series = [{ id: 1, source: '11', title: 'Kept' }];
    await b.get('/v1/manga/search?lang=en');
    // Kept on for three days, given while fetched again (lib/cache.ts).
    expect(keys.get('manga:v2:sw-source-list:all')).toBe(72 * HOUR);
    expect(keys.get('manga:v2:sw-search:11:POPULAR:1:')).toBe(72 * HOUR);
    // By what a series is, never by the number this Suwayomi has it by: a Suwayomi that starts
    // afresh numbers its series again, and its numbers are its own.
    expect(keys.get(`manga:v2:sw-series:${sid(1)}`)).toBe(72 * HOUR);
    expect(keys.get(`manga:v2:sw-chapters:${sid(1)}`)).toBe(72 * HOUR);
    expect(keys.get(`manga:v2:sw-readable:${sid(1)}`)).toBe(72 * HOUR);
    expect([...keys.keys()].filter((k) => k.includes('local'))).toEqual([]);
  });
});

describe('what a site writes oddly', () => {
  it('reads an entry of several chapters in its place, and a site’s HTML codes as letters', async () => {
    const { b, sw } = await setup();
    const named = [{ name: 'Vol.2 Chapter 8', n: 8 }, { name: 'Vol.1 Ch.1-7 : Official Translation (Batch)', n: 1.7 }, { name: 'Chapter 8.5 - Tom &amp; Ann', n: 8.5 }];
    sw.state.series = [{ id: 7, source: '11', title: 'Boner&#8217;s Ark', chapters: named.map((x) => x.n), named, said: { author: null, artist: null, description: '**Year:** 1968 · **Views:** 1,200\nA captain and his &quot;ark&quot;.' } }];
    const page = await b.get(`/v1/manga/source/${sid(7)}`);
    expect(page.body.title).toBe('Boner’s Ark');
    expect(page.body.description).toBe('A captain and his "ark".');
    const list = await b.get(`/v1/manga/source/${sid(7)}/chapters`);
    const got = list.body.chapters.map((c: { chapter: string | null; title: string | null }) => [c.chapter, c.title]);
    expect(got).toEqual([['1', 'Vol.1 Ch.1-7 : Official Translation (Batch)'], ['8', null], ['8.5', 'Tom & Ann']]);
    const found = await b.get(`/v1/manga/search?q=ark`);
    expect(found.body.items.map((f: MangaFound) => f.card.title)).toContain('Boner’s Ark');
  });
});

describe('a search nothing goes by', () => {
  const ani = (id: number, title: string, adult = false): AniCard => ({ id, title, names: [title], cover: true, kind: 'manga', format: 'Manga', status: 'ongoing', year: 2020, adult });
  let shelfDir = '';
  beforeEach(async () => { shelfDir = await mkdtemp(join(tmpdir(), 'breader-closest-')); });
  afterEach(async () => { await rm(shelfDir, { recursive: true, force: true }); });

  it('gives the 3 closest names, by the reader’s 18+, and none once something is found', async () => {
    const shelf = makeShelf(join(shelfDir, 'shelf.jsonl'));
    const { b, sw } = await setup([], undefined, {}, undefined, { saved: shelf });
    sw.state.series = [{ id: 1, source: '11', title: 'Quiet Blade' }];
    await shelf.add({ al: ani(1, 'Yuuna Springs') });
    await shelf.add({ al: ani(2, 'Yuuna Night', true) });
    await shelf.add({ al: ani(9, 'Quiet Life') });
    const few = await b.get('/v1/manga/search?q=yunna');
    expect(few.body.items).toEqual([]);
    expect(few.body.closest).toEqual(['Yuuna Springs']);
    for (const id of [3, 4, 5]) await shelf.add({ al: ani(id, `Yuuna ${id}`) });
    expect((await b.get('/v1/manga/search?q=yunna')).body.closest).toHaveLength(3);
    expect((await b.get('/v1/manga/search?q=yunna&adultOnly=1')).body.closest).toEqual(['Yuuna Night']);
    expect((await b.get('/v1/manga/search?q=quiet')).body).not.toHaveProperty('closest');
    expect((await b.get('/v1/manga/search?q=zzzqqq')).body).not.toHaveProperty('closest');
    const streamed = await b.get('/v1/manga/search?q=yunna&stream=1');
    expect(streamed.body).toContain('"closest":["Yuuna');
  });

  it('gives each name once, however it’s written', async () => {
    const names = ['Yuuna', 'YUUNA', 'Yona'].map((title, i) => ({ id: `al:${i}`, title }));
    const { b } = await setup([], undefined, {}, undefined, { saved: { kinds: async () => new Map(), names: async () => names } });
    expect((await b.get('/v1/manga/search?q=yunna')).body.closest).toEqual(['Yuuna', 'Yona']);
  });

  it('still answers when the shelf can’t be read', async () => {
    const saved = { kinds: async () => new Map(), names: async () => { throw new Error('disk'); } };
    const { b } = await setup([], undefined, {}, undefined, { saved });
    const r = await b.get('/v1/manga/search?q=yunna');
    expect(r.status).toBe(200);
    expect(r.body).not.toHaveProperty('closest');
  });

  it('says a streamed search was short too', async () => {
    const { b, sw } = await setup();
    sw.state.sources = [];
    const plain = await b.get('/v1/manga/search?q=yunna');
    expect(plain.body.short).toBe(true);
    expect((await b.get('/v1/manga/search?q=yunna&stream=1')).body).toContain('"short":true');
  });
});

describe('a series from a source', () => {
  it('says which language a series is in, and nothing of one on a source for many', async () => {
    const { b, sw } = await setup();
    sw.state.sources.push({ id: '66', name: 'Everywhere', lang: 'all', isNsfw: false, supportsLatest: true });
    sw.state.series = [
      { id: 1, source: '55', title: 'Em português' },
      { id: 2, source: '66', title: 'Anywhere' },
    ];
    expect((await b.get(`/v1/manga/source/${sid(1, '55')}`)).body.readIn).toBe('pt-br');
    expect((await b.get(`/v1/manga/source/${sid(2, '66')}`)).body).not.toHaveProperty('readIn');
  });

  it('opens a Suwayomi series, its chapters and pages, pages for signed-in readers only and kept', async () => {
    const { b, app, sw } = await setup();
    sw.state.series = [
      { id: 7, source: '11', title: 'Read me', chapters: [1, 2], genre: [] },
      { id: 8, source: '44', title: 'After dark', genre: ['Adult'] },
      { id: 10, source: '44', title: 'Quiet night' },
      { id: 9, source: '11', title: 'Never', genre: ['Shota'] },
    ];
    const r = await b.get(`/v1/manga/source/${sid(7)}`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      id: sid(7),
      title: 'Read me',
      cover: `/v1/manga/source/${sid(7)}/cover`,
      status: 'ongoing',
      readIn: 'en',
      adult: false,
      side: false,
      kind: null,
      source: 'Asura Scans',
      authors: ['Writer', 'Drawer'],
      description: 'What it is.\n\nMore.',
      genres: [],
      link: 'https://example.com/s',
    });
    const list = await b.get(`/v1/manga/source/${sid(7)}/chapters`);
    expect(list.body.lang).toBe('en');
    expect(list.body.chapters).toEqual([
      { id: cid(7, 7000), chapter: '1', volume: null, title: null, pages: 0, external: null, groups: [{ id: 'Some Scans', name: 'Some Scans' }], at: 1700000000000 },
      { id: cid(7, 7001), chapter: '2', volume: null, title: null, pages: 0, external: null, groups: [], at: 1700000000000 },
    ]);

    const chapter = `/v1/manga/source/chapter/${cid(7, 7001)}`;
    // The same for everyone: no cookie needed, any site may read it, Cloudflare keeps it.
    const count = await app.request(chapter, { headers: { origin: 'https://elsewhere.example' } });
    expect(await count.json()).toEqual({ pages: 3 });
    expect(count.headers.get('cache-control')).toBe('public, max-age=300');
    expect(count.headers.get('access-control-allow-origin')).toBe('*');
    expect(count.headers.get('vary')).toBeNull();
    expect((await b.get(chapter)).body).toEqual({ pages: 3 });
    const page = await app.request(`${chapter}/2`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('image/png');
    expect(page.headers.get('cache-control')).toBe('public, max-age=2592000');
    expect(page.headers.get('access-control-allow-origin')).toBe('*');
    await b.get(`${chapter}/2`);
    expect(sw.calls.filter((c) => c.op === 'picture')).toHaveLength(1);
    const past = await b.get(`${chapter}/3`);
    expect(past.status).toBe(404);
    expect(past.body.message).toBe('That chapter has no page there.');
    expect(past.headers.get('cache-control')).toBe('no-store');
    const cover = await app.request(`/v1/manga/source/${sid(7)}/cover`);
    expect(cover.headers.get('content-type')).toBe('image/png');
    expect(cover.headers.get('cache-control')).toMatch(/^public, max-age=\d+$/);
    expect(cover.headers.get('access-control-allow-origin')).toBe('*');

    const shut = await b.get(`/v1/manga/source/${sid(8, '44')}`);
    expect(shut.status).toBe(403);
    expect(shut.body.code).toBe('manga_adult');
    expect((await b.get(`/v1/manga/source/${sid(8, '44')}?adult=1`)).status).toBe(200);
    expect((await b.get(`/v1/manga/source/${sid(10, '44')}`)).status).toBe(200);
    const gone = [`/v1/manga/source/${sid(9)}?adult=1`, `/v1/manga/source/${sid(9)}/cover`, `/v1/manga/source/${sid(404)}`, `/v1/manga/source/chapter/${cid(7, 7999)}`];
    for (const path of gone) {
      expect((await b.get(path)).status, path).toBe(404);
    }
    // Named the old way, by the number the laptop's own Suwayomi had it by, or not an id at all.
    expect((await b.get('/v1/manga/source/sw:7')).status).toBe(400);
    expect((await b.get('/v1/manga/source/sw:abc')).status).toBe(400);
  });

  it('gives up on a dead page at once when its page list was just asked, and asks a list kept a while again once', async () => {
    const { b, sw } = await setup();
    sw.state.series = [
      { id: 7, source: '11', title: 'Dead now', chapters: [1, 2] },
      { id: 8, source: '11', title: 'Dead later', chapters: [1, 2] },
    ];
    sw.state.deadPictures = new Set([7, 8]);
    const ops = () => sw.calls.map((c) => c.op).filter((op) => op === 'pages' || op === 'picture');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      expect((await b.get(`/v1/manga/source/chapter/${cid(8, 8000)}`)).body).toEqual({ pages: 3 });
      sw.calls.length = 0;
      // Its list asked just now: the same list again would name the same dead picture.
      const now = await b.get(`/v1/manga/source/chapter/${cid(7, 7000)}/0`);
      expect(now.status).toBe(503);
      expect(now.body.code).toBe('manga_unreachable');
      expect(ops()).toEqual(['pages', 'picture']);
      sw.calls.length = 0;
      // A list kept a while: the site may have moved its pictures, so it's asked again, once.
      vi.setSystemTime(Date.now() + 61_000);
      const later = await b.get(`/v1/manga/source/chapter/${cid(8, 8000)}/0`);
      expect(later.status).toBe(503);
      expect(ops()).toEqual(['picture', 'pages', 'picture']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads a series another Suwayomi found, taking it in from its site by its address first', async () => {
    const { b, sw } = await setup();
    sw.state.series = [{ id: 7, source: '11', title: 'Read me', chapters: [1, 2] }];
    // This Suwayomi has found nothing yet: the chapter was listed by another, the laptop's.
    sw.state.hasAll = false;
    const page = await b.get(`/v1/manga/source/chapter/${cid(7, 7001)}/0`);
    expect(page.status).toBe(200);
    expect(sw.calls.map((c) => c.op)).toEqual(['restore', 'out', 'series', 'chapters', 'pages', 'picture']);
    // Taken in once, it's read as any series Suwayomi found itself.
    expect((await b.get(`/v1/manga/source/${sid(7)}`)).body.title).toBe('Read me');
    expect((await b.get(`/v1/manga/source/chapter/${cid(7, 7000)}`)).body).toEqual({ pages: 3 });
    expect(sw.calls.filter((c) => c.op === 'restore')).toHaveLength(1);
    // One its site hasn't isn't there.
    expect((await b.get(`/v1/manga/source/${sid(404)}`)).status).toBe(404);
  });

  it('never takes one in whose address leads off its source’s site', async () => {
    const { b, sw } = await setup();
    sw.state.sources = sw.state.sources.map((src) => ({ ...src, baseUrl: 'https://site.test' }));
    for (const address of ['@elsewhere.test/x', '//elsewhere.test/x', 'https://elsewhere.test/x', 'http://api:8787/health']) {
      const id = seriesId('11', address);
      expect((await b.get(`/v1/manga/source/${id}`)).status).toBe(404);
      expect((await b.get(`/v1/manga/source/${id}/cover`)).status).toBe(404);
    }
    expect(sw.calls.map((c) => c.op)).not.toContain('restore');
    // One on the site itself is asked for.
    await b.get(`/v1/manga/source/${seriesId('11', 'https://site.test/x')}`);
    expect(sw.calls.map((c) => c.op)).toContain('restore');
  });

  it('reads the same series after its Suwayomi starts afresh and numbers every series again', async () => {
    const { b, app, sw } = await setup();
    sw.state.series = [
      { id: 7, source: '11', title: 'Read me', chapters: [1, 2] },
      { id: 8, source: '11', title: 'Not me', chapters: [5, 6, 7, 8] },
    ];
    const chapter = `/v1/manga/source/chapter/${cid(7, 7001)}`;
    expect((await b.get(chapter)).body).toEqual({ pages: 3 });
    expect((await b.get(`${chapter}/0`)).status).toBe(200);
    expect((await app.request(`/v1/manga/source/${sid(7)}/cover`)).status).toBe(200);

    // As Azure's Suwayomi does each time it wakes: 7 is now 8's number, and 8 is 7's.
    sw.state.local = new Map([[7, 8], [8, 7]]);
    const named = (op: string) => sw.calls.filter((c) => c.op === op).map((c) => c.source);
    expect((await b.get(`/v1/manga/source/${sid(7)}`)).body.title).toBe('Read me');
    expect((await b.get(`/v1/manga/source/${sid(8)}`)).body.title).toBe('Not me');
    const list = await b.get(`/v1/manga/source/${sid(7)}/chapters`);
    expect(list.body.chapters.map((c: { chapter: string }) => c.chapter)).toEqual(['1', '2']);
    expect((await b.get(`${chapter}/1`)).status).toBe(200);
    expect((await b.get(`/v1/manga/source/chapter/${cid(7, 7000)}/0`)).status).toBe(200);
    expect(named('picture')).toEqual(['7', '7', '7']);
    expect((await app.request(`/v1/manga/source/${sid(8)}/cover`)).status).toBe(200);
    expect(named('thumbnail')).toEqual(['7', '8']);
    const other = await b.get(`/v1/manga/source/${sid(8)}/chapters`);
    expect(other.body.chapters.map((c: { chapter: string }) => c.chapter)).toEqual(['5', '6', '7', '8']);
  });
});

describe('a copy whose page fails', () => {
  const page = (series: number, n = 0) => `/v1/manga/source/chapter/${cid(series, series * 1000)}/${n}`;

  /** Two series on Suwayomi, each with a page read already, so a page of either asks for its picture alone. */
  async function reading() {
    const made = await setup([], undefined, {}, undefined, { askBackEvery: 10 });
    made.sw.state.series = [{ id: 7, source: '11', title: 'One' }, { id: 8, source: '11', title: 'Two' }];
    expect((await made.b.get(page(7))).status).toBe(200);
    expect((await made.b.get(page(8))).status).toBe(200);
    return made;
  }

  it('is down for everyone when its site won’t send it and Suwayomi is well', async () => {
    const { b, sw, manga } = await reading();
    sw.state.deadPictures.add(7);
    expect((await b.get(page(7, 1))).body.code).toBe('manga_unreachable');
    expect(await manga.down.places()).toEqual([sid(7)]);
    expect((await b.get(page(7, 2))).body.code).toBe('manga_down');
  });

  it('is never down for Suwayomi itself refusing, answering 502 or having no sources yet, and reads once it’s back', async () => {
    const { b, sw, manga } = await reading();
    const all = sw.state.sources;
    const troubles = [
      { goes: () => { sw.state.refused = true; }, back: () => { sw.state.refused = false; } },
      { goes: () => { sw.state.down = true; }, back: () => { sw.state.down = false; } },
      {
        goes: () => { sw.state.noPictures = true; sw.state.sources = all.slice(0, 1); },
        back: () => { sw.state.noPictures = false; sw.state.sources = all; },
      },
    ];
    for (const { goes, back } of troubles) {
      goes();
      const r = await b.get(page(7, 1));
      expect(r.status).toBe(503);
      expect(r.body.code).toBe('manga_engine_away');
      expect(await manga.down.places()).toEqual([]);
      back();
    }
    expect((await b.get(page(7, 1))).status).toBe(200);
  });

  it('counts a page that took too long only while Suwayomi is well', async () => {
    const { b, sw, manga } = await reading();
    sw.state.slowPictures = true;
    sw.state.down = true;
    expect((await b.get(page(7, 1))).body.code).toBe('manga_engine_away');
    expect(await manga.down.places()).toEqual([]);
    sw.state.down = false;
    expect((await b.get(page(7, 1))).body.code).toBe('manga_unreachable');
    expect(await manga.down.places()).toEqual([sid(7)]);
  });

  it('comes back by itself as Suwayomi answers again, when it was marked just before Suwayomi went', async () => {
    const { b, sw, manga } = await reading();
    // Shutting down: its pictures fail first, while it still says it's well.
    sw.state.noPictures = true;
    expect((await b.get(page(7, 1))).status).toBe(503);
    expect(await manga.down.places()).toEqual([sid(7)]);
    sw.state.refused = true;
    expect((await b.get(page(8, 1))).body.code).toBe('manga_engine_away');
    await new Promise((done) => setTimeout(done, 50));
    expect(await manga.down.places()).toEqual([sid(7)]);
    sw.state.refused = false;
    sw.state.noPictures = false;
    await vi.waitFor(async () => expect(await manga.down.places()).toEqual([]));
    expect((await b.get(page(7, 1))).status).toBe(200);
  });

  it('keeps a copy down from well before Suwayomi went away', async () => {
    const { b, sw, manga } = await reading();
    sw.state.deadPictures.add(7);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await b.get(page(7, 1));
      vi.setSystemTime(Date.now() + 10 * MIN);
      sw.state.refused = true;
      await b.get(page(8, 1));
      sw.state.refused = false;
      await new Promise((done) => setTimeout(done, 60));
      expect(await manga.down.places()).toEqual([sid(7)]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says it’s out of reach, as a site is, once Suwayomi has been away for long, so the app reads another copy', async () => {
    const { b, sw, manga } = await reading();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      sw.state.refused = true;
      expect((await b.get(page(7, 1))).body.code).toBe('manga_engine_away');
      vi.setSystemTime(Date.now() + 4 * MIN);
      expect((await b.get(page(7, 1))).body.code).toBe('manga_unreachable');
      expect(await manga.down.places()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a chapter its site gives another address', () => {
  const uploads = (...all: Array<[number, string, number]>) => all.map(([n, by, width]) => ({ n, by, width }));
  const page = (chapter: number, n = 0) => `/v1/manga/source/chapter/${cid(7, chapter)}/${n}`;

  /** A series on Suwayomi as its site had it, then moved: every chapter by another address there, these uploads. */
  async function moved(was: SwSeries['uploads'], now: SwSeries['uploads'], store?: Store) {
    const made = await setup([], store);
    const series: SwSeries = { id: 7, source: '11', title: 'Moved', uploads: was, now };
    made.sw.state.series = [series];
    const lists = () => made.sw.calls.filter((c) => c.op === 'chapters').length;
    /** The chapters the series' list gives, by id. */
    const ids = async () => (await made.b.get(`/v1/manga/source/${sid(7)}/chapters`)).body.chapters.map((c: { id: string }) => c.id);
    /** How wide a page's picture is, which says whose upload it's from. */
    const width = async (path: string) => {
      const r = await made.app.request(path);
      expect(r.status).toBe(200);
      return new DataView(await r.arrayBuffer()).getUint32(16);
    };
    return { ...made, series, lists, ids, width };
  }

  it('gives its pages by the address it had, asking the site for the chapters again once', async () => {
    const { b, manga, lists, width } = await moved(uploads([1, 'A', 100], [2, 'A', 200], [3, 'A', 300]), uploads([1, 'A', 100], [2, 'A', 200], [3, 'A', 300]));
    expect(await width(page(7001))).toBe(200);
    expect(await width(page(7001, 1))).toBe(200);
    expect((await b.get(`/v1/manga/source/chapter/${cid(7, 7002)}`)).body).toEqual({ pages: 3 });
    expect(await width(page(7002))).toBe(300);
    expect(lists()).toBe(1);
    // By its new address too.
    expect(await width(page(7100))).toBe(100);
    expect(await manga.down.places()).toEqual([]);
  });

  it('asks for the chapters once however many of them are opened at the same time', async () => {
    const { b, sw, lists } = await moved(uploads([1, 'A', 100], [2, 'A', 200], [3, 'A', 300]), uploads([1, 'A', 100], [2, 'A', 200], [3, 'A', 300]));
    sw.state.lag.set('11', 20);
    const all = await Promise.all([7000, 7001, 7002].map((c) => b.get(`/v1/manga/source/chapter/${cid(7, c)}`)));
    expect(all.map((r) => r.body)).toEqual([{ pages: 3 }, { pages: 3 }, { pages: 3 }]);
    expect(lists()).toBe(1);
  });

  it('tells uploads of one number apart by who made them, and never takes one for another', async () => {
    const was = uploads([1, 'A', 100], [1, 'B', 150], [2, 'A', 200], [2, 'B', 250]);
    // B's second chapter is gone, and C's new.
    const { b, manga, width } = await moved(was, uploads([1, 'B', 150], [1, 'A', 100], [2, 'C', 270], [2, 'A', 200]));
    expect(await width(page(7000))).toBe(100);
    expect(await width(page(7001))).toBe(150);
    expect(await width(page(7002))).toBe(200);
    const gone = await b.get(page(7003));
    expect(gone.status).toBe(404);
    expect(gone.body.code).toBe('manga_not_found');
    expect(await manga.down.places()).toEqual([]);
  });

  it('gives its pages though Suwayomi let go of the old ones before, as the series’ page opened', async () => {
    const store = new MemoryStore(1000);
    const { ids, lists, width } = await moved(uploads([1, 'A', 100], [2, 'A', 200]), uploads([1, 'A', 100], [2, 'A', 200]), store);
    // Listed by the ids they had, and read by either.
    expect(await ids()).toEqual([cid(7, 7000), cid(7, 7001)]);
    expect(await width(page(7001))).toBe(200);
    expect(await width(page(7101))).toBe(200);
    expect(lists()).toBe(1);
  });

  it('is found by every API copy sharing the store', async () => {
    const store = new MemoryStore(1000);
    const one = await moved(uploads([1, 'A', 100], [2, 'A', 200]), uploads([1, 'A', 100], [2, 'A', 200]), store);
    expect(await one.width(page(7000))).toBe(100);
    const two = await setup([], store);
    two.sw.state.series = one.sw.state.series;
    // Another chapter, whose pages no copy has listed yet.
    expect((await two.b.get(page(7001))).status).toBe(200);
    expect(two.sw.calls.map((c) => c.op)).not.toContain('chapters');
  });

  it('is found when its site moves it again', async () => {
    const { series, lists, width } = await moved(uploads([1, 'A', 100], [2, 'A', 200]), uploads([1, 'A', 100], [2, 'A', 200]));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      expect(await width(page(7001))).toBe(200);
      series.now = series.uploads;
      vi.setSystemTime(Date.now() + 2 * MIN);
      expect(await width(page(7000))).toBe(100);
      expect(await width(page(7100, 1))).toBe(100);
      expect(lists()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the first id it had however often its site moves it, a new one listed by its own', async () => {
    const store = new MemoryStore(1000);
    const { series, ids, width } = await moved(uploads([1, 'A', 100], [2, 'A', 200]), uploads([1, 'A', 100], [2, 'A', 200]), store);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await ids();
      series.now = uploads([1, 'A', 100], [2, 'A', 200], [3, 'A', 300]);
      vi.setSystemTime(Date.now() + 11 * MIN);
      // What's kept first, the site's behind it.
      await ids();
      await vi.waitFor(async () => expect(await ids()).toEqual([cid(7, 7000), cid(7, 7001), cid(7, 7202)]));
      for (const chapter of [7001, 7101, 7201]) expect(await width(page(chapter))).toBe(200);
      // None points at an address between.
      const kept = (await store.get(`manga:v1:sw-moved:${sid(7)}`)) as Array<[string, string]>;
      expect(Object.fromEntries(kept)).toEqual({ '/chapter/7000': '/chapter/7200', '/chapter/7001': '/chapter/7201', '/chapter/7100': '/chapter/7200', '/chapter/7101': '/chapter/7201' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('is known for a year from the last time its list was made', async () => {
    const DAY = 24 * 60 * MIN;
    const { ids, lists, width } = await moved(uploads([1, 'A', 100], [2, 'A', 200]), uploads([1, 'A', 100], [2, 'A', 200]), new MemoryStore(1000));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await ids();
      vi.setSystemTime(Date.now() + 300 * DAY);
      await ids();
      expect(lists()).toBe(2);
      vi.setSystemTime(Date.now() + 300 * DAY);
      expect(await width(page(7001))).toBe(200);
      expect(lists()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is found again by the list kept when where it went is lost', async () => {
    const store = new MemoryStore(1000);
    const { ids, width } = await moved(uploads([1, 'A', 100], [1, 'B', 150], [2, 'A', 200]), uploads([1, 'B', 150], [1, 'A', 100], [2, 'A', 200]), store);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // A's first chapter is listed second now, still by its own id.
      expect(await ids()).toEqual([cid(7, 7001), cid(7, 7000), cid(7, 7002)]);
      await store.set(`manga:v1:sw-moved:${sid(7)}`, null, 1);
      vi.setSystemTime(Date.now() + 2 * MIN);
      expect(await width(page(7000))).toBe(100);
      expect(await width(page(7001))).toBe(150);
      expect(await ids()).toEqual([cid(7, 7001), cid(7, 7000), cid(7, 7002)]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads by the ids of a list kept from before, though Suwayomi let go of those since', async () => {
    const kept = new Map<string, { at: number; v: unknown }>();
    archiveTo({
      keep: (kind, key, v) => { kept.set(`${kind}:${key}`, { at: Date.now(), v }); },
      find: async (kind, key) => kept.get(`${kind}:${key}`),
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const was = await moved(uploads([1, 'A', 100], [2, 'A', 200]), undefined);
      const old = [cid(7, 7000), cid(7, 7001)];
      expect(await was.ids()).toEqual(old);
      vi.setSystemTime(Date.now() + 40 * 24 * 60 * MIN);
      // A store with nothing in it, and a Suwayomi that has only the new addresses.
      const { sw, ids, width } = await moved(uploads([1, 'A', 100], [2, 'A', 200]), undefined, new MemoryStore(1000));
      sw.state.series[0].moves = 1;
      expect(await ids()).toEqual(old);
      expect(await width(page(7001))).toBe(200);
      expect(await ids()).toEqual(old);
    } finally {
      vi.useRealTimers();
      archiveTo(null);
    }
  });

  it('is found by the list kept when Suwayomi let go of where it was last too', async () => {
    const { series, ids, width } = await moved(uploads([1, 'A', 100], [2, 'A', 200]), uploads([1, 'A', 100], [2, 'A', 200]));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await ids();
      series.moves = 2;
      vi.setSystemTime(Date.now() + 2 * MIN);
      expect(await width(page(7001))).toBe(200);
      expect(await ids()).toEqual([cid(7, 7000), cid(7, 7001)]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([[0, cid(7, 7001)], [1, cid(7, 7101)]])('is never taken for another by a list kept from before that one came (moved %i times)', async (moves, other) => {
    const { series, ids } = await moved(uploads([1, 'A', 100]), undefined);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      if (moves === 1) series.now = series.uploads;
      expect(await ids()).toEqual([cid(7, 7000)]);
      // Suwayomi has B's by now, not the list kept; then A's is gone.
      series.uploads = uploads([1, 'A', 100], [1, 'B', 150]);
      series.now = [{ n: 1, by: 'B', width: 150, at: 1 }];
      series.movesTo = moves;
      vi.setSystemTime(Date.now() + 11 * MIN);
      await ids();
      await vi.waitFor(async () => expect(await ids()).toEqual([other]));
    } finally {
      vi.useRealTimers();
    }
  });

  it('has its new id, which reads, when nothing kept says it had another', async () => {
    const { sw, ids, width } = await moved(uploads([1, 'A', 100], [2, 'A', 200]), undefined);
    sw.state.series[0].moves = 1;
    expect(await ids()).toEqual([cid(7, 7100), cid(7, 7101)]);
    expect(await width(page(7101))).toBe(200);
  });

  it('is listed by its first id again when its site goes back to the address it had', async () => {
    const { series, ids, width } = await moved(uploads([1, 'A', 100], [2, 'A', 200]), uploads([1, 'A', 100], [2, 'A', 200]));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      expect(await ids()).toEqual([cid(7, 7000), cid(7, 7001)]);
      series.movesTo = 0;
      series.now = series.uploads;
      vi.setSystemTime(Date.now() + 2 * MIN);
      expect(await width(page(7100))).toBe(100);
      expect(await ids()).toEqual([cid(7, 7000), cid(7, 7001)]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never shares its id with another chapter its site gives the old address', async () => {
    const { series, ids, width } = await moved(uploads([1, 'A', 100]), uploads([1, 'A', 100]));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      expect(await ids()).toEqual([cid(7, 7000)]);
      series.movesTo = 0;
      series.now = uploads([5, 'A', 500], [1, 'A', 100]);
      vi.setSystemTime(Date.now() + 2 * MIN);
      expect(await width(page(7100))).toBe(100);
      expect(await ids()).toEqual([cid(7, 7100), cid(7, 7000)]);
      expect(await width(page(7000))).toBe(500);
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes nothing for a series whose chapters stayed where they were', async () => {
    const store = new MemoryStore(1000);
    const set = vi.spyOn(store, 'set');
    const { ids } = await moved(uploads([1, 'A', 100], [2, 'A', 200]), undefined, store);
    expect(await ids()).toEqual([cid(7, 7000), cid(7, 7001)]);
    expect(set.mock.calls.map((c) => c[0]).filter((k) => k.includes('sw-moved'))).toEqual([]);
  });

  it('isn’t there when its site has it no more, never down, its list asked again once a minute at most', async () => {
    const { b, manga, lists } = await moved(uploads([1, 'A', 100], [2, 'A', 200]), uploads([1, 'A', 100]));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const goneNow = async () => {
        const r = await b.get(page(7001));
        expect(r.status).toBe(404);
        expect(r.body.code).toBe('manga_not_found');
      };
      await goneNow();
      await goneNow();
      expect(lists()).toBe(1);
      vi.setSystemTime(Date.now() + 61_000);
      await goneNow();
      expect(lists()).toBe(2);
      expect(await manga.down.places()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('isn’t down when it’s gone and its pages are still kept from before', async () => {
    const kept = new Map<string, { at: number; v: unknown }>();
    archiveTo({
      keep: (kind, key, v) => { kept.set(`${kind}:${key}`, { at: Date.now(), v }); },
      find: async (kind, key) => kept.get(`${kind}:${key}`),
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { b, manga, series } = await moved(uploads([1, 'A', 100], [2, 'A', 200]), undefined);
      expect((await b.get(`/v1/manga/source/chapter/${cid(7, 7001)}`)).body).toEqual({ pages: 3 });
      series.now = uploads([1, 'A', 100]);
      vi.setSystemTime(Date.now() + 2 * MIN);
      await b.get(`/v1/manga/source/${sid(7)}/chapters`);
      expect((await b.get(page(7001))).body.code).toBe('manga_not_found');
      expect(await manga.down.places()).toEqual([]);
    } finally {
      vi.useRealTimers();
      archiveTo(null);
    }
  });

  it('comes back by the hourly check, by the address it was marked down with', async () => {
    const { b, sw, manga, series } = await moved(uploads([1, 'A', 100]), undefined);
    sw.state.deadPictures.add(7);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      expect((await b.get(page(7000))).body.code).toBe('manga_unreachable');
      expect(await manga.down.places()).toEqual([sid(7)]);
      sw.state.deadPictures.clear();
      series.now = series.uploads;
      vi.setSystemTime(Date.now() + 61 * MIN);
      await manga.down.check((chapter, n) => manga.sourcePage(chapter, n, true), async () => []);
      expect(await manga.down.places()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the chapters that moved between two lists', () => {
  const c = (url: string, chapterNumber: number, name = `Ch. ${chapterNumber}`, scanlator: string | null = null) => ({ url, name, chapterNumber, scanlator });

  it('are the same number where it comes once in each, whatever they’re called', () => {
    expect(movedIn([c('a', 1, 'Ch. 1'), c('b', 2)], [c('x', 1, 'Chapter 1: Start', 'A'), c('y', 2)])).toEqual([['a', 'x'], ['b', 'y']]);
  });

  it('are none where the address stayed, or the chapter is only new or only gone', () => {
    expect(movedIn([c('a', 1), c('b', 2)], [c('a', 1), c('z', 3)])).toEqual([]);
    expect(movedIn([], [c('a', 1)])).toEqual([]);
  });

  it('need the same name and scanlator where a number comes more than once', () => {
    const before = [c('a', 1, 'Ch. 1', 'A'), c('b', 1, 'Ch. 1', 'B')];
    expect(movedIn(before, [c('x', 1, 'Ch. 1', 'B'), c('y', 1, 'Ch. 1', 'A')])).toEqual([['a', 'y'], ['b', 'x']]);
    // One gone, and another's in its place.
    expect(movedIn(before, [c('b', 1, 'Ch. 1', 'B'), c('z', 1, 'Ch. 1', 'C')])).toEqual([]);
    // The other one said to be by who made the one gone.
    expect(movedIn(before, [c('b', 1, 'Ch. 1', 'A')])).toEqual([]);
    expect(movedIn([before[0]], [c('x', 1, 'Ch. 1', 'C'), c('y', 1, 'Ch. 1', 'D')])).toEqual([]);
  });

  it('leave out one that could be either of two', () => {
    const twice = [c('a', 1, 'Ch. 1', 'A'), c('b', 1, 'Ch. 1', 'A')];
    expect(movedIn(twice, [c('x', 1, 'Ch. 1', 'A'), c('y', 1, 'Ch. 1', 'A')])).toEqual([]);
    expect(movedIn([twice[0]], [c('x', 1, 'Ch. 1', 'A'), c('y', 1, 'Ch. 1', 'A')])).toEqual([]);
  });

  it('never take two with no number for one unless they’re called the same', () => {
    expect(movedIn([c('a', -1, 'Extra')], [c('x', -1, 'Notice')])).toEqual([]);
    expect(movedIn([c('a', -1, 'Extra')], [c('x', -1, 'Extra')])).toEqual([['a', 'x']]);
  });
});

describe('a series’ copies', () => {
  const uploadsBy = (groups: Array<[string, number]>) => {
    const out: Array<{ n: number; by: string; width: number }> = [];
    for (const [by, width] of groups) {
      for (let n = 1; n <= 4; n++) out.push({ n, by, width });
    }
    return out;
  };

  it('measures each group’s pages on the same chapter, and keeps what it found a day', async () => {
    const keys = new Map<string, number>();
    const store: Store = {
      async get() {
        return undefined;
      },
      async set(key, _value, ttl) {
        keys.set(key, ttl);
      },
    };
    const { b, sw } = await setup([], store);
    sw.state.series = [{ id: 7, source: '11', title: 'Haikyu!!', uploads: uploadsBy([['official', 700], ['unofficial', 1067]]) }];
    const r = await b.get(`/v1/manga/source/${sid(7)}/copies`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      chapters: 4,
      copies: [
        { group: { id: 'official', name: 'Official' }, chapters: 4, width: 700, height: 1600 },
        { group: { id: 'unofficial', name: 'Unofficial' }, chapters: 4, width: 1067, height: 1600 },
      ],
    });
    // Two pages from the middle of chapter 3 in each.
    expect(sw.calls.filter((c) => c.op === 'picture')).toHaveLength(4);
    // Fresh a day, and kept on for three.
    expect(keys.get(`manga:v1:copies:${sid(7)}:`)).toBe(72 * HOUR);
  });

  it('says so when not one page could be measured, and keeps nothing', async () => {
    const keys = new Map<string, number>();
    const store: Store = {
      async get() {
        return undefined;
      },
      async set(key, _value, ttl) {
        keys.set(key, ttl);
      },
    };
    const { b, sw } = await setup([], store);
    // Its pages are too short to say their size.
    sw.state.series = [{ id: 8, source: '11', title: 'Blank' }];
    const r = await b.get(`/v1/manga/source/${sid(8)}/copies`);
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('manga_unreachable');
    expect(keys.has(`manga:v1:copies:${sid(8)}:`)).toBe(false);
    expect((await b.get('/v1/manga/source/sw:abc/copies')).status).toBe(400);
  });

  it('keys each series a search finds by its names, an edition said apart', async () => {
    const { b, sw } = await setup();
    sw.state.series = [
      { id: 7, source: '11', title: 'Haikyuu!!' },
      { id: 9, source: '33', title: 'Haikyu!! (Color)' },
    ];
    const r = await b.get('/v1/manga/search?q=haikyu&lang=en');
    const named = r.body.items.map((x: MangaFound) => [x.card.title, x.keys, x.edition]);
    expect(named).toEqual([
      ['Haikyuu!!', ['haikyu'], null],
      ['Haikyu!! (Color)', ['haikyu'], 'Color'],
    ]);
  });
});

describe('how a search ranks', () => {
  const found = (source: string, title: string, side = false, names = [title], people?: string[]): Found => ({
    item: { kind: 'source', source, card: { id: `sw:${title.length}`, title, cover: null, status: null, adult: false, side, kind: null } },
    names,
    ...(people ? { people } : {}),
  });
  const place = (key: string, name: string, lot: Place['lot']): Place => ({ key, name, lot });
  const titlesOf = (items: MangaFound[]) => items.map((x) => `${x.source}: ${x.card.title}`);

  it('puts what was searched for first, then what more places have, then each place in turn, side works last', () => {
    const a = place('sw1', 'A', async () => ({ found: [], next: null }));
    const c = place('sw2', 'C', async () => ({ found: [], next: null }));
    const items = rank('berserk', [
      { place: a, found: [found('A', 'Vagabond'), found('A', 'Berserk: Fan Book', true), found('A', 'Monster')] },
      { place: c, found: [found('C', 'Monster'), found('C', 'Bérserk!'), found('C', 'Pluto')] },
    ]);
    expect(titlesOf(items)).toEqual(['C: Bérserk!', 'C: Monster', 'A: Monster', 'A: Vagabond', 'C: Pluto', 'A: Berserk: Fan Book']);
  });

  it('tells the same series by any of its names', () => {
    const md = place('md', 'MangaDex', async () => ({ found: [], next: null }));
    const sw = place('sw1', 'Asura Scans', async () => ({ found: [], next: null }));
    const items = rank(undefined, [
      { place: sw, found: [found('Asura Scans', 'Other'), found('Asura Scans', 'Frieren: Beyond Journey’s End')] },
      { place: md, found: [found('MangaDex', 'Sousou no Frieren', false, ['Sousou no Frieren', 'Frieren: Beyond Journey’s End'])] },
    ]);
    expect(titlesOf(items)).toEqual(['MangaDex: Sousou no Frieren', 'Asura Scans: Frieren: Beyond Journey’s End', 'Asura Scans: Other']);
    expect(seriesName('Omniscient Reader’s Viewpoint').key).toBe(seriesName("OMNISCIENT  reader's viewpoint!").key);
  });

  it('tells it by its main title alone when the same people made it, and not when they didn’t or aren’t known', () => {
    const md = place('md', 'MangaDex', async () => ({ found: [], next: null }));
    const sw = place('sw1', 'Weeb Central', async () => ({ found: [], next: null }));
    const frieren = found('MangaDex', 'Sousou no Frieren', false, ['Sousou no Frieren', "Frieren: Beyond Journey's End"], ['Yamada Kanehito', 'Abe Tsukasa']);
    const items = rank(undefined, [
      { place: md, found: [frieren, found('MangaDex', 'Attack on Titan: Before the Fall', false, ['Attack on Titan: Before the Fall'], ['Suzukaze Ryou'])] },
      { place: sw, found: [found('Weeb Central', 'Frieren', false, ['Frieren'], ['Kanehito YAMADA']), found('Weeb Central', 'Attack on Titan', false, ['Attack on Titan'], ['Isayama Hajime']), found('Weeb Central', 'Sousou', false, ['Sousou'])] },
    ]);
    expect(titlesOf(items)).toEqual(['MangaDex: Sousou no Frieren', 'Weeb Central: Frieren', 'MangaDex: Attack on Titan: Before the Fall', 'Weeb Central: Attack on Titan', 'Weeb Central: Sousou']);
    // Unknown people: a main title alone isn't enough.
    const alone = rank(undefined, [{ place: md, found: [found('MangaDex', 'Sousou no Frieren', false, ["Frieren: Beyond Journey's End"])] }, { place: sw, found: [found('Weeb Central', 'Frieren')] }]);
    expect(alone.map((x) => x.source)).toEqual(['MangaDex', 'Weeb Central']);
    expect(sameSeries([alone[0]], alone[1])).toBe(false);
    expect(sameSeries([items[0]], items[1])).toBe(true);
    expect(sameSeries([items[2]], items[3])).toBe(false);
  });

  it('keeps one site’s "X - subtitle" apart from its "X", whoever made both and however they’re grouped', () => {
    const wc = place('sw1', 'Weeb Central', async () => ({ found: [], next: null }));
    const mf = place('sw2', 'MangaFire', async () => ({ found: [], next: null }));
    const isayama = ['Hajime Isayama'];
    const items = rank(undefined, [
      { place: mf, found: [found('MangaFire', 'Attack on Titan', false, ['Attack on Titan'], isayama), found('MangaFire', 'Monster')] },
      {
        place: wc,
        found: [
          found('Weeb Central', 'Monster'),
          found('Weeb Central', 'Attack on Titan', false, ['Attack on Titan'], isayama),
          found('Weeb Central', 'Attack on Titan - No Regrets', false, ['Attack on Titan - No Regrets'], [...isayama, 'Gan Sunaaku']),
          found('Weeb Central', 'Attack on Titan - No Regrets (Color)', false, ['Attack on Titan - No Regrets (Color)'], [...isayama, 'Gan Sunaaku']),
        ],
      },
    ]);
    // Two places have each of the first two; the spin-off is one site's alone.
    expect(titlesOf(items)).toEqual(['MangaFire: Attack on Titan', 'Weeb Central: Attack on Titan', 'Weeb Central: Monster', 'MangaFire: Monster', 'Weeb Central: Attack on Titan - No Regrets', 'Weeb Central: Attack on Titan - No Regrets (Color)']);
    const [aot, aotWc, , , noRegrets, color] = items;
    expect(sameSeries([aot, aotWc], noRegrets)).toBe(false);
    expect(sameSeries([noRegrets], color)).toBe(true);
    // A group the model got wrong joins them no more on one site, while another site's X still joins.
    const wrong = (f: MangaFound) => ({ ...f, keys: [...f.keys, 'G2EEEE95AF7F3'] });
    expect(sameSeries([wrong(aotWc)], wrong(noRegrets))).toBe(false);
    expect(sameSeries([wrong(aot)], wrong(aotWc))).toBe(true);
    // Two sites' Frieren, one with its subtitle: still one.
    const frieren = found('MangaDex', 'Frieren', false, ['Frieren'], ['Yamada Kanehito']);
    const [one, two] = rank(undefined, [{ place: mf, found: [found('MangaFire', 'Frieren: Beyond Journey’s End', false, ['Frieren: Beyond Journey’s End'], ['Yamada Kanehito'])] }, { place: wc, found: [frieren] }]);
    expect(sameSeries([one], two)).toBe(true);
  });

  it('keeps a oneshot apart from the series it shares names and people with', () => {
    const al = place('al', 'AniList', async () => ({ found: [], next: null }));
    const md = place('md', 'MangaDex', async () => ({ found: [], next: null }));
    // As AniList and MangaDex name them.
    const series = found('AniList', 'Tokyo Ghoul', false, ['Tokyo Ghoul', 'Tokyo Kushu', '東京喰種', 'トーキョーグール'], ['Ishida Sui']);
    const oneshot = found('MangaDex', 'Tokyo Ghoul (Oneshot)', false, ['Tokyo Ghoul (Oneshot)', 'Tokyo Kushu', 'トーキョーグール', '東京喰種'], ['Ishida Sui']);
    const copy = found('MangaDex', 'Toukyou Ghoul', false, ['Toukyou Ghoul', '東京喰種'], ['Ishida Sui']);
    const items = rank(undefined, [{ place: al, found: [series] }, { place: md, found: [oneshot, copy] }]);
    expect(titlesOf(items)).toEqual(['AniList: Tokyo Ghoul', 'MangaDex: Toukyou Ghoul', 'MangaDex: Tokyo Ghoul (Oneshot)']);
    const [tg, , os] = items;
    expect(sameSeries([tg], os)).toBe(false);
    expect(sameSeries([os], tg)).toBe(false);
    expect(sameSeries([tg], items[1])).toBe(true);
    // Two sites' copies of the same oneshot are still one.
    const sw = place('sw', 'Weeb Central', async () => ({ found: [], next: null }));
    const [other] = rank(undefined, [{ place: sw, found: [found('Weeb Central', 'Tokyo Ghoul [One-Shot]', false, ['Tokyo Ghoul [One-Shot]', 'Tokyo Kushu'], ['Ishida Sui'])] }]);
    expect(sameSeries([os], other)).toBe(true);
  });

  it('looks for a series’ other copies by its main titles too', () => {
    expect(wantedName(['Frieren'], { names: ['sousounofrieren', 'frieren'] } as never)).toBe(true);
    expect(wantedName(["Frieren: Beyond Journey's End"], { names: ['frieren'] } as never)).toBe(true);
    expect(wantedName(['Monster'], { names: ['frieren'] } as never)).toBe(false);
    const md = { kind: 'mangadex', ...namesOf(['Sousou no Frieren', "Frieren: Beyond Journey's End"]) } as MangaFound;
    expect(namesIn([md])).toEqual(['sosonofrieren', 'frierenbeyondjorneysend', 'frieren']);
  });

  it('asks a late place again with the next lot, and leaves out one that failed', async () => {
    const quick = place('md', 'MangaDex', async () => ({ found: [found('MangaDex', 'Quick')], next: '10' }));
    const late = place('sw7', 'Late Scans', () => new Promise(() => {}));
    const broken = place('sw5', 'Broken', async () => {
      throw new Error('nope');
    });
    const r = await find([quick, late, broken], undefined, undefined, 50);
    expect(titlesOf(r.items)).toEqual(['MangaDex: Quick']);
    expect(r.next).toBe('sw7:0,md:10');
    // Not every site was asked, so a miss may not be one.
    expect(r.short).toBe(true);
    const whole = await find([quick], undefined, undefined, 50);
    expect(whole.short).toBeUndefined();

    const asked: string[] = [];
    const watch = (p: Place): Place => place(p.key, p.name, (at) => {
      asked.push(`${p.key}:${at}`);
      return p.lot(at);
    });
    await find([watch(quick), watch(late), watch(broken)], undefined, 'md:10', 50);
    expect(asked).toEqual(['md:10']);
  });

  it('waits a while longer for the first place to come when every one is late', async () => {
    const slow = place('sw1', 'Slow Scans', () => new Promise((done) => setTimeout(() => done({ found: [found('Slow Scans', 'Slow')], next: '10' }), 100)));
    const stuck = place('sw2', 'Stuck Scans', () => new Promise(() => {}));
    const r = await find([slow, stuck], undefined, undefined, 20);
    expect(titlesOf(r.items)).toEqual(['Slow Scans: Slow']);
    expect(r.next).toBe('sw1:10,sw2:0');
  });

  it('answers soon after the first place brings something, a slower one joining with the next lot, unless every place is waited for', async () => {
    const quick = place('sw1', 'Quick Scans', async () => ({ found: [found('Quick Scans', 'Quick')], next: null }));
    const slow = () => place('sw2', 'Slow Scans', () => new Promise((done) => setTimeout(() => done({ found: [found('Slow Scans', 'Slow')], next: null }), 200)));
    let r = await find([quick, slow()], undefined, undefined, 5_000, 20);
    expect(titlesOf(r.items)).toEqual(['Quick Scans: Quick']);
    expect(r.next).toBe('sw2:0');

    r = await find([quick, slow()], undefined, undefined, 5_000, null);
    expect(titlesOf(r.items).sort()).toEqual(['Quick Scans: Quick', 'Slow Scans: Slow']);
    expect(r.next).toBeNull();
  });

  it('says why when every place failed', async () => {
    const broken = place('sw5', 'Broken', async () => {
      throw new Error('nope');
    });
    await expect(find([broken], undefined, undefined, 50)).rejects.toThrow('nope');
  });
});

describe('browsing the quick sources, searching every one', () => {
  /** Four series in Asura Scans, four in Manga Demon, whose site takes 150 ms over every call. */
  function quickAndSlow(sw: ReturnType<typeof fakeSuwayomi>) {
    for (const n of [1, 2, 3, 4]) {
      sw.state.series.push({ id: n, source: '11', title: `Quick ${n}` });
      sw.state.series.push({ id: 10 + n, source: '22', title: `Slow ${n}` });
    }
    sw.state.lag.set('22', 150);
  }
  const listsOf = (sw: ReturnType<typeof fakeSuwayomi>, source: string) => sw.calls.filter((c) => c.op === 'search' && c.source === source).length;

  it('leaves out of browsing a source too slow over a lot it hasn’t seen, and still searches it by name', async () => {
    const { b, sw } = await setup([], undefined, {}, 500);
    quickAndSlow(sw);
    // Not timed yet: asked, and timed.
    let r = await b.get('/v1/manga/search?lang=en');
    expect(shown(r.body)).toContain('Manga Demon: Slow 1');
    const lists = listsOf(sw, '22');

    r = await b.get('/v1/manga/search?lang=en&sort=new');
    expect(shown(r.body).filter((t) => t.startsWith('Manga Demon'))).toEqual([]);
    expect(shown(r.body)).toContain('Asura Scans: Quick 1');
    expect(listsOf(sw, '22')).toBe(lists);

    r = await b.get('/v1/manga/search?q=slow&lang=en');
    expect(shown(r.body)).toContain('Manga Demon: Slow 1');
  });

  it('browses the sources only, and MangaDex too in a search by name', async () => {
    const { b, sw, dexCalls } = await setup(['Dex One']);
    sw.state.series = [{ id: 1, source: '11', title: 'Asura One' }];
    let r = await b.get('/v1/manga/search?lang=en');
    expect(shown(r.body)).toEqual(['Asura Scans: Asura One']);
    expect(dexCalls).toEqual([]);

    r = await b.get('/v1/manga/search?q=one&lang=en');
    expect(shown(r.body).sort()).toEqual(['Asura Scans: Asura One', 'MangaDex: Dex One']);
  });

  it('browses Top rated on MangaDex alone, as no source lists by rating', async () => {
    const { b, sw } = await setup(['Dex One']);
    sw.state.series = [{ id: 1, source: '11', title: 'Asura One' }];
    const r = await b.get('/v1/manga/search?lang=en&sort=rated');
    expect(shown(r.body)).toEqual(['MangaDex: Dex One']);
  });

  it('browses MangaDex when Suwayomi is down', async () => {
    const { b, sw } = await setup(['Dex One']);
    sw.state.down = true;
    const r = await b.get('/v1/manga/search?lang=en');
    expect(r.status).toBe(200);
    expect(shown(r.body)).toEqual(['MangaDex: Dex One']);
  });

  it('browses the quickest source when not one is quick enough', async () => {
    const { b, sw } = await setup([], undefined, {}, 500);
    sw.state.sources = sw.state.sources.filter((s) => s.id === '11' || s.id === '22');
    quickAndSlow(sw);
    sw.state.lag.set('11', 100);
    // Not timed yet: both asked, and both found too slow.
    let r = await b.get('/v1/manga/search?lang=en');
    expect(shown(r.body)).toContain('Manga Demon: Slow 1');
    const lists = listsOf(sw, '22');

    r = await b.get('/v1/manga/search?lang=en&sort=new');
    expect(shown(r.body)).toEqual(['Asura Scans: Quick 1', 'Asura Scans: Quick 2', 'Asura Scans: Quick 3', 'Asura Scans: Quick 4']);
    expect(listsOf(sw, '22')).toBe(lists);
  });

  it('looking for one series’ copies, checks only the series going by its name', async () => {
    const { b, sw, dexCalls } = await setup(['Haikyuu!!', 'Haikyu Fan Book']);
    sw.state.series = [
      { id: 1, source: '11', title: 'Haikyu!!' },
      { id: 2, source: '11', title: 'Haikyu!! dj - Rally' },
      { id: 3, source: '11', title: 'Haikyu!! (Color)' },
    ];
    const r = await b.get('/v1/manga/search?q=haikyu&lang=en&names=haikyu');
    expect(r.status).toBe(200);
    expect(shown(r.body).sort()).toEqual(['Asura Scans: Haikyu!!', 'Asura Scans: Haikyu!! (Color)', 'MangaDex: Haikyuu!!']);
    expect(sw.calls.filter((c) => c.op === 'series')).toHaveLength(2);
    expect(dexCalls.filter((u) => u.pathname.endsWith('/feed'))).toHaveLength(1);

    const bad = await b.get('/v1/manga/search?q=haikyu&lang=en&names=haikyu!!');
    expect(bad.status).toBe(400);
  });

  it('looking for one series’ copies, takes one list from MangaDex a lot, even with none of them', async () => {
    const others = Array.from({ length: 25 }, (_, i) => `Other ${i + 1}`);
    const { b, dexCalls } = await setup(others);
    const r = await b.get('/v1/manga/search?q=haikyu&lang=en&names=haikyu');
    expect(r.status).toBe(200);
    expect(r.body.items).toEqual([]);
    expect(dexCalls.filter((u) => u.pathname === '/manga')).toHaveLength(1);
    expect(r.body.next).toBe('md:10');
  });

  it('shelves every source’s Popular and Updated lists ahead of readers, slow ones too, and browses them without asking a site', async () => {
    const { b, sw, manga, dexCalls } = await setup(['Dex One'], undefined, {}, 500);
    quickAndSlow(sw);
    // Found slow by a reader's lot before it had a shelf.
    await b.get('/v1/manga/search?lang=en');
    expect(shown((await b.get('/v1/manga/search?lang=en&sort=new')).body).filter((t) => t.startsWith('Manga Demon'))).toEqual([]);

    await manga.warm();
    // MangaDex isn't browsed beside the sources, so isn't shelved either.
    expect(dexCalls).toEqual([]);
    // Asura Scans: Popular and Updated. Manga Demon has no Updated. Their covers kept too.
    expect(sw.calls.filter((c) => c.op === 'search' && c.source === '11').map((c) => c.type).sort()).toContain('LATEST');
    expect(sw.calls.filter((c) => c.op === 'thumbnail')).toHaveLength(8);

    // Every source on Browse, from its shelf, however slow its site: nothing asked of any.
    const before = sw.calls.length;
    let r = await b.get('/v1/manga/search?lang=en');
    expect(shown(r.body).sort()).toEqual(['Asura Scans: Quick 1', 'Asura Scans: Quick 2', 'Asura Scans: Quick 3', 'Asura Scans: Quick 4', 'Manga Demon: Slow 1', 'Manga Demon: Slow 2', 'Manga Demon: Slow 3', 'Manga Demon: Slow 4']);
    expect(r.body.next).toBeNull();
    r = await b.get('/v1/manga/search?lang=en&sort=new');
    expect(shown(r.body)).toHaveLength(8);
    expect(sw.calls.slice(before)).toEqual([]);

    // Shelved again, a while later, its covers aren't fetched twice.
    await manga.warm();
    expect(sw.calls.filter((c) => c.op === 'thumbnail')).toHaveLength(8);
  });

  it('brings up to 40 a lot from each shelf, what was asked for only, and carries on down it', async () => {
    const { b, sw, manga } = await setup();
    sw.state.sources = sw.state.sources.filter((s) => s.id === '11');
    for (let n = 1; n <= 90; n++) {
      // Every third for adults.
      const genre = n % 3 === 0 ? ['Manga', 'Adult'] : ['Manga'];
      sw.state.series.push({ id: n, source: '11', title: `Series ${n}`, genre });
    }
    await manga.warm();
    const before = sw.calls.length;
    let r = await b.get('/v1/manga/search?lang=en');
    expect(r.body.items).toHaveLength(40);
    expect(shown(r.body).slice(0, 3)).toEqual(['Asura Scans: Series 1', 'Asura Scans: Series 2', 'Asura Scans: Series 4']);
    expect(r.body.next).toBe('sw11:s59');
    r = await b.get(`/v1/manga/search?lang=en&next=${r.body.next}`);
    expect(r.body.items).toHaveLength(20);
    expect(r.body.next).toBeNull();
    // With 18+, every one.
    r = await b.get('/v1/manga/search?lang=en&adult=1');
    expect(shown(r.body)[2]).toBe('Asura Scans: Series 3');
    expect(sw.calls.slice(before)).toEqual([]);
    expect((await b.get('/v1/manga/search?next=sw11:s3.10')).status).toBe(400);
  });
});

describe('a Suwayomi with a login', () => {
  it('logs in with the name and password in its address, sent as a header and not in the address', () => {
    const { base, login } = suwayomiAddress('https://breader:p%40ss@sw.breader.site/');
    expect(base).toBe('https://sw.breader.site');
    expect(login.authorization).toBe(`Basic ${Buffer.from('breader:p@ss').toString('base64')}`);
  });

  it('sends no login to one without', () => {
    const { base, login } = suwayomiAddress('http://suwayomi:4567');
    expect(base).toBe('http://suwayomi:4567');
    expect(login).toEqual({});
  });
});

describe('a source chapter’s title', () => {
  it('drops the number it starts with, which the reader shows already', () => {
    expect(chapterTitle('Ch. 4 - (Stick)', 4)).toBe('(Stick)');
    expect(chapterTitle('Chapter 8 - Message', 8)).toBe('Message');
    expect(chapterTitle('Chapter 12: Signal', 12)).toBe('Signal');
    expect(chapterTitle('Vol.1 Ch.2 Start', 2)).toBe('Start');
    expect(chapterTitle('Episode 007 \u2014 Back', 7)).toBe('Back');
    expect(chapterTitle('Ch. 4.5 - Extra', 4.5)).toBe('Extra');
    expect(chapterTitle('Chapter 4', 4)).toBeNull();
    expect(chapterTitle('4', 4)).toBeNull();
  });

  it('keeps a name that only looks like it starts with a number', () => {
    expect(chapterTitle('4 Seconds', 4)).toBe('4 Seconds');
    expect(chapterTitle('Chapter 4.5', 4)).toBe('Chapter 4.5');
    expect(chapterTitle('Ch. 40 - Later', 4)).toBe('Ch. 40 - Later');
    expect(chapterTitle('Prologue', -1)).toBe('Prologue');
    expect(chapterTitle('  ', -1)).toBeNull();
  });

  it('drops a site’s stand-in for a title it doesn’t have', () => {
    expect(chapterTitle('Unknown', 3)).toBeNull();
    expect(chapterTitle('Ch. 3 - Unknown', 3)).toBeNull();
    expect(chapterTitle('N/A', -1)).toBeNull();
    expect(chapterTitle('Unknown Soldier', 3)).toBe('Unknown Soldier');
  });
});

describe('a source’s chapters, tidied', () => {
  const DAY = 86_400_000;
  const ch = (n: number, title: string | null, at: number, by = 'official') =>
    ({ id: `sw:${n}`, chapter: String(n), volume: null, title, pages: 0, external: null, groups: [{ id: by, name: by }], at });

  it('drops a title many chapters share, and a scanlator’s tag with a scrap after it', () => {
    const out = tidy([ch(1, '(1r0n) f2', 1), ch(2, '(1r0n) f2', 2 * DAY), ch(3, '(1r0n) f2', 3 * DAY), ch(4, '(1r0n) f', 4 * DAY), ch(5, '(1r0n) Phantoms of the Dead', 5 * DAY), ch(6, 'The Journey', 6 * DAY)]);
    expect(out.map((c) => c.title)).toEqual([null, null, null, null, 'Phantoms of the Dead', 'The Journey']);
  });

  it('forgets dates when nearly every chapter has the same one, the day they were fetched', () => {
    const fetched = 20_000 * DAY + 3_600_000;
    const out = tidy([ch(1, null, fetched), ch(2, null, fetched + 60_000), ch(3, null, fetched + 120_000), ch(4, null, fetched + 180_000), ch(5, null, fetched + 240_000)]);
    expect(out.map((c) => c.at)).toEqual([0, 0, 0, 0, 0]);
    const real = tidy([ch(1, null, DAY), ch(2, null, 9 * DAY), ch(3, null, 30 * DAY)]);
    expect(real.map((c) => c.at)).toEqual([DAY, 9 * DAY, 30 * DAY]);
  });

  it('keeps official and unofficial as two copies, named properly', () => {
    const out = tidy([ch(1, null, DAY, 'official'), ch(1, null, DAY, 'unofficial')]);
    expect(out.map((c) => c.groups[0])).toEqual([{ id: 'official', name: 'Official' }, { id: 'unofficial', name: 'Unofficial' }]);
  });
});

describe('a search by name', () => {
  const keys = (...titles: string[]) => titles.map((t) => seriesName(t).key);

  it('keeps series going by what was searched for, by the whole of it or its main words', () => {
    expect(namedLike('frieren', keys('Sousou no Frieren'))).toBe(true);
    expect(namedLike('sousou no frieren', keys("Frieren - Beyond Journey's End"))).toBe(true);
    expect(namedLike('Frieren', keys('Mieruko-chan'))).toBe(false);
    expect(namedLike('frieren', keys("The Duke's Darling Daughter-in-Law"))).toBe(false);
    expect(namedLike('one piece', keys('One Punch-Man'))).toBe(false);
    expect(namedLike('one piece', keys('ONE PIECE (Official Colored)'))).toBe(true);
    expect(namedLike('no', keys('Kimetsu no Yaiba'))).toBe(true);
    expect(namedLike('葬送のフリーレン', keys('Sousou no Frieren', '葬送のフリーレン'))).toBe(true);
  });
});

describe('the storage pool before a source', () => {
  it('reads a page from the pool, asking Suwayomi for no picture, and tells the uploads it served it', async () => {
    const asked: string[] = [];
    const pooled = async (chapterId: string, n: number) => {
      asked.push(`${chapterId}:${n}`);
      if (n === 0) return { data: jpeg(20), type: 'image/jpeg' };
      return null;
    };
    const saw: string[] = [];
    const uploads = { saw: async (chapterId: string, n: number) => { saw.push(`${chapterId}:${n}`); } } as unknown as Uploads;
    const { b, sw } = await setup([], undefined, {}, undefined, { pooled }, uploads);
    sw.state.series = [{ id: 7, source: '11', title: 'Read me', chapters: [1, 2] }];
    await b.get(`/v1/manga/source/${sid(7)}/chapters`);
    const chapter = `/v1/manga/source/chapter/${cid(7, 7001)}`;
    const r = await b.get(`${chapter}/0`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/jpeg');
    expect(sw.calls.filter((c) => c.op === 'picture')).toHaveLength(0);
    expect((await b.get(`${chapter}/1`)).status).toBe(200);
    expect(sw.calls.filter((c) => c.op === 'picture')).toHaveLength(1);
    expect(asked).toEqual([`${cid(7, 7001)}:0`, `${cid(7, 7001)}:1`]);
    expect(saw).toEqual([`${cid(7, 7001)}:0`, `${cid(7, 7001)}:1`]);
  });
});

describe('a reader’s own sources', () => {
  const ASURA = 'eu.kanade.tachiyomi.extension.en.asurascans';
  const DEMON = 'eu.kanade.tachiyomi.extension.en.mangademon';
  const LATE = 'eu.kanade.tachiyomi.extension.en.latenight';
  const FLAME = 'eu.kanade.tachiyomi.extension.en.flamecomics';
  /** Asura Scans is the core; Manga Demon and Late Night (18+) are approved for readers; Flame Comics was asked for and failed. */
  const forReaders: ReaderSources = { readerOnly: new Set([DEMON, LATE, FLAME]), approved: new Set([DEMON, LATE]) };

  async function withOwn(readerSources: () => Promise<ReaderSources> = async () => forReaders) {
    const made = await setup(['Omniscient Dex'], undefined, {}, undefined, { readerSources });
    made.sw.state.pkgs = new Map([['11', ASURA], ['22', DEMON], ['33', FLAME], ['44', LATE]]);
    made.sw.state.series = [
      { id: 1, source: '11', title: 'Omniscient Reader' },
      { id: 2, source: '22', title: 'Omniscient Demon' },
      { id: 3, source: '33', title: 'Omniscient Flame' },
      { id: 4, source: '44', title: 'Omniscient Night' },
    ];
    return made;
  }
  const searched = (calls: Array<{ op: string; source?: string }>) => [...new Set(calls.filter((c) => c.op === 'search').map((c) => c.source))].sort();

  it('asks only the core for a reader who added none', async () => {
    const { b, sw } = await withOwn();
    const r = await b.get('/v1/manga/search?q=omniscient&lang=en&adult=1');
    expect(r.status).toBe(200);
    expect(shown(r.body).sort()).toEqual(['Asura Scans: Omniscient Reader', 'MangaDex: Omniscient Dex']);
    expect(searched(sw.calls)).toEqual(['11']);
  });

  it('asks a reader’s own approved source for them, and never one that isn’t approved', async () => {
    const { b, sw } = await withOwn();
    const r = await b.get(`/v1/manga/search?q=omniscient&lang=en&ext=${DEMON},${FLAME}`);
    expect(shown(r.body).sort()).toEqual(['Asura Scans: Omniscient Reader', 'Manga Demon: Omniscient Demon', 'MangaDex: Omniscient Dex']);
    expect(searched(sw.calls)).toEqual(['11', '22']);

    // Another reader, after: their search shows nothing of the first one's source, kept or not.
    const before = sw.calls.length;
    const other = await b.get('/v1/manga/search?q=omniscient&lang=en');
    expect(shown(other.body).sort()).toEqual(['Asura Scans: Omniscient Reader', 'MangaDex: Omniscient Dex']);
    expect(searched(sw.calls.slice(before))).toEqual([]);
  });

  it('asks a source of theirs the store marks 18+ with 18+ off too: only 18+ series hide', async () => {
    const { b } = await withOwn();
    const off = await b.get(`/v1/manga/search?q=omniscient&lang=en&ext=${LATE}`);
    expect(shown(off.body)).toContain('Late Night: Omniscient Night');
    const on = await b.get(`/v1/manga/search?q=omniscient&lang=en&adult=1&ext=${LATE}`);
    expect(shown(on.body)).toContain('Late Night: Omniscient Night');
  });

  it('browses a reader’s own source for them alone too', async () => {
    const { b } = await withOwn();
    const mine = await b.get(`/v1/manga/search?lang=en&ext=${DEMON}`);
    expect(shown(mine.body)).toContain('Manga Demon: Omniscient Demon');
    const theirs = await b.get('/v1/manga/search?lang=en');
    expect(shown(theirs.body).filter((t) => t.startsWith('Manga Demon'))).toEqual([]);
  });

  it('leaves out the defaults a reader turned off, MangaDex too, and only for them', async () => {
    const { b, sw } = await withOwn();
    const r = await b.get(`/v1/manga/search?q=omniscient&lang=en&ext=${DEMON}&off=mangadex,${ASURA}`);
    expect(r.status).toBe(200);
    expect(shown(r.body)).toEqual(['Manga Demon: Omniscient Demon']);
    expect(searched(sw.calls)).toEqual(['22']);
    const other = await b.get('/v1/manga/search?q=omniscient&lang=en');
    expect(shown(other.body).sort()).toEqual(['Asura Scans: Omniscient Reader', 'MangaDex: Omniscient Dex']);
  });

  it('gives where the walk found a series, only the places the reader’s sources would ask', async () => {
    const { b, manga } = await withOwn();
    const place = (kind: 'mangadex' | 'source', id: string, source: string) => {
      const card = { id, title: 'Omniscient', cover: null, status: null, adult: false, side: false, kind: 'manhwa' };
      return { found: { kind, source, card, keys: [], stems: [], people: [], edition: null } as unknown as MangaFound, copies: null };
    };
    const dex = 'a1c7c817-4e59-43b7-9365-09675a149a6f';
    const asura = seriesId('11', '/omniscient');
    const demon = seriesId('22', '/omniscient');
    manga.keepPlaces({ lang: 'en', places: [place('mangadex', dex, 'MangaDex'), place('source', asura, 'Asura Scans'), place('source', demon, 'Manga Demon')] });
    const ids = (r: { body: { saved: { places: Array<{ found: MangaFound }> } } }) => r.body.saved.places.map((p) => p.found.card.id);
    // A reader who added none: the core and MangaDex, never another reader's own source.
    expect(ids(await b.get(`/v1/manga/source/${asura}/places`))).toEqual([dex, asura]);
    expect(ids(await b.get(`/v1/manga/series/${dex}/places?ext=${DEMON}`))).toEqual([dex, asura, demon]);
    expect(ids(await b.get(`/v1/manga/source/${demon}/places?ext=${DEMON}&off=mangadex,${ASURA}`))).toEqual([demon]);
    const never = await b.get(`/v1/manga/source/${seriesId('11', '/never')}/places`);
    expect(never.status).toBe(200);
    expect(never.body.saved).toBeNull();
  });

  it('gives no place on a source taken away from everyone', async () => {
    const { b, manga } = await withOwn();
    const place = (id: string) => {
      const card = { id, title: 'Omniscient', cover: null, status: null, adult: false, side: false, kind: 'manhwa' };
      return { found: { kind: 'source', source: 'Any', card, keys: [], stems: [], people: [], edition: null } as unknown as MangaFound, copies: null };
    };
    const asura = seriesId('11', '/omniscient');
    const gone = seriesId(GONE_SOURCES[0].id, '/omniscient');
    manga.keepPlaces({ lang: 'en', places: [place(gone), place(asura)] });
    const r = await b.get(`/v1/manga/source/${asura}/places`);
    expect(r.body.saved.places.map((p: { found: MangaFound }) => p.found.card.id)).toEqual([asura]);
    const kept = await manga.placesOf(asura);
    expect(kept?.places.map((p) => p.found.card.id)).toEqual([asura]);
  });

  it('never leaves a reader’s own source out by its being off', async () => {
    const { b, sw } = await withOwn();
    const r = await b.get(`/v1/manga/search?q=omniscient&lang=en&ext=${DEMON}&off=${DEMON}`);
    expect(shown(r.body)).toContain('Manga Demon: Omniscient Demon');
    expect(searched(sw.calls)).toEqual(['11', '22']);
  });

  it('asks MangaDex all the same when every other source is off', async () => {
    const { b, sw } = await withOwn();
    const r = await b.get(`/v1/manga/search?q=omniscient&lang=en&off=mangadex,${ASURA}`);
    expect(shown(r.body)).toEqual(['MangaDex: Omniscient Dex']);
    expect(searched(sw.calls)).toEqual([]);
  });

  it('refuses an off list that isn’t sources, or longer than an address has room for', async () => {
    const { b } = await withOwn();
    expect((await b.get('/v1/manga/search?q=x&off=dex')).status).toBe(400);
    const long = Array.from({ length: 250 }, (_, i) => `eu.kanade.tachiyomi.extension.en.s${i}`).join(',');
    expect(long.length).toBeGreaterThan(MOST_OFF_LENGTH);
    expect((await b.get(`/v1/manga/search?q=x&off=${long}`)).status).toBe(400);
  });

  it('takes many defaults off, more than a library’s own most', async () => {
    const { b } = await withOwn();
    const many = Array.from({ length: 100 }, (_, i) => `eu.kanade.tachiyomi.extension.en.s${i}`);
    const r = await b.get(`/v1/manga/search?q=omniscient&lang=en&off=${[...many, ASURA].join(',')}`);
    expect(r.status).toBe(200);
  });

  it('sees a source of theirs put on Suwayomi since its list was kept, fetching it again once a minute at most', async () => {
    const { b, sw } = await withOwn();
    const demon = sw.state.sources.find((s) => s.id === '22')!;
    const night = sw.state.sources.find((s) => s.id === '44')!;
    sw.state.sources = sw.state.sources.filter((s) => s !== demon && s !== night);
    await b.get('/v1/manga/search?q=omniscient&lang=en');
    const lists = sw.state.sourceLists;
    sw.state.sources.push(demon);

    const r = await b.get(`/v1/manga/search?q=omniscient&lang=en&ext=${DEMON}`);
    expect(shown(r.body)).toContain('Manga Demon: Omniscient Demon');
    expect(sw.state.sourceLists).toBe(lists + 1);

    // Another lacking within the minute: the list kept stands.
    await b.get(`/v1/manga/search?q=omniscient&lang=en&adult=1&ext=${LATE}`);
    expect(sw.state.sourceLists).toBe(lists + 1);
    // None lacking: never fetched again.
    await b.get(`/v1/manga/search?q=omniscient&lang=en&ext=${DEMON}`);
    expect(sw.state.sourceLists).toBe(lists + 1);
  });

  it('carries on only in the places this reader may ask, whatever next names', async () => {
    const { b, sw } = await withOwn();
    const r = await b.get('/v1/manga/search?q=omniscient&lang=en&next=sw22:1,sw11:1');
    expect(r.status).toBe(200);
    expect(searched(sw.calls)).toEqual(['11']);
  });

  it('refuses a list that isn’t extensions, or too long', async () => {
    const { b } = await withOwn();
    expect((await b.get('/v1/manga/search?q=x&ext=not-one')).status).toBe(400);
    const many = Array.from({ length: 31 }, (_, i) => `eu.kanade.tachiyomi.extension.en.s${i}`).join(',');
    expect((await b.get(`/v1/manga/search?q=x&ext=${many}`)).status).toBe(400);
  });

  it('leaves Suwayomi out, and says the search is short, while it can’t tell whose sources are whose', async () => {
    const { b, sw } = await withOwn(async () => {
      throw new Error('database away');
    });
    const r = await b.get(`/v1/manga/search?q=omniscient&lang=en&ext=${DEMON}`);
    expect(r.status).toBe(200);
    expect(shown(r.body)).toEqual(['MangaDex: Omniscient Dex']);
    expect(r.body.short).toBe(true);
    expect(searched(sw.calls)).toEqual([]);
  });

  it('shelves only the core’s lists ahead of readers', async () => {
    const { sw, manga } = await withOwn();
    await manga.warm();
    expect(searched(sw.calls)).toEqual(['11']);
  });

  it('keeps a reader’s own sources from pushing out the rest when there are too many places', async () => {
    // The core named last, and this reader's 30, each a site in two languages: 61 places with MangaDex.
    const many: ReaderSources = { readerOnly: new Set(), approved: new Set() };
    const { b, sw } = await withOwn(async () => many);
    sw.state.sources = [{ id: '11', name: 'Zeta Core', lang: 'en', isNsfw: false, supportsLatest: true }];
    sw.state.pkgs = new Map([['11', ASURA]]);
    const own: string[] = [];
    for (let i = 0; i < 30; i++) {
      const pkg = `eu.kanade.tachiyomi.extension.all.own${i}`;
      for (const [n, lang] of [[100, 'en'], [200, 'fr']] as const) {
        sw.state.sources.push({ id: String(n + i), name: `Aa Own ${i}`, lang, isNsfw: false, supportsLatest: true });
        sw.state.pkgs.set(String(n + i), pkg);
      }
      many.readerOnly.add(pkg);
      many.approved.add(pkg);
      own.push(pkg);
    }
    await b.get(`/v1/manga/search?q=omniscient&ext=${own.join(',')}`);
    // 50 asked at most: the core and MangaDex, and 48 of the reader's own.
    expect(searched(sw.calls)).toContain('11');
    expect(searched(sw.calls)).toHaveLength(49);
  });
});
