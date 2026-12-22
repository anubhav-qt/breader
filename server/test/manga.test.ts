import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newLibraryKey } from '@breader/shared';
import { describe, expect, it, vi } from 'vitest';
import { makeApp } from '../src/app.ts';
import { connectRedis, type Store } from '../src/lib/cache.ts';
import { log } from '../src/log.ts';
import { Disk } from '../src/manga/disk.ts';
import { makeManga, type MangaOptions } from '../src/manga/index.ts';
import { ANTHOLOGY_ID, DOUJINSHI_ID, USER_AGENT } from '../src/manga/mangadex.ts';
import { Gate, Pace } from '../src/manga/pace.ts';
import { plain } from '../src/manga/plain.ts';
import type { Uploads } from '../src/manga/uploads.ts';
import { app as plainApp, browser, deps, ORIGIN } from './helpers.ts';
import { jpeg as poolJpeg } from './pool-fakes.ts';

/*
 * A MangaDex of our own, answering the calls Breader makes as MangaDex does, so the rules it keeps
 * can be checked: who it says it is, what it leaves out, what it reports, and how little it asks.
 */

const FRIEREN = 'a1c7c817-4e59-43b7-9365-09675a149a6f';
const ADULT = 'b2c7c817-4e59-43b7-9365-09675a149a6f';
const NEVER = 'c3c7c817-4e59-43b7-9365-09675a149a6f';
const LOLI = '2d1f5d56-a1e5-4d0d-a961-2193588b08ec';
const SHOTA = 'ddefd648-5140-4e5f-ba18-4eca4071d19b';
const ch = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const tag = (id: string, name: string, group = 'theme') => ({ id, type: 'tag', attributes: { name: { en: name }, group } });
const series = (id: string, over: Record<string, unknown> = {}, tags = [tag('t-adv', 'Adventure', 'genre')]) => ({
  id,
  type: 'manga',
  attributes: {
    title: { en: 'Sousou no Frieren' },
    altTitles: [{ en: 'Frieren: Beyond Journey’s End' }, { ja: '葬送のフリーレン' }],
    description: { en: 'The **demon king** is dead.\n\n---\n\n[Official site](https://example.com)' },
    links: { engtl: 'https://www.viz.com/frieren', al: '118586', mal: '126287', amz: 'javascript:alert(1)', raw: 'https://websunday.net/frieren' },
    originalLanguage: 'ja',
    publicationDemographic: 'shounen',
    status: 'ongoing',
    year: 2020,
    contentRating: 'safe',
    tags,
    availableTranslatedLanguages: ['en', 'pt-br', null],
    ...over,
  },
  relationships: [
    { id: 'a1', type: 'author', attributes: { name: 'Yamada Kanehito' } },
    { id: 'a2', type: 'artist', attributes: { name: 'Abe Tsukasa' } },
    { id: 'c1', type: 'cover_art', attributes: { fileName: 'cover-1.jpg' } },
  ],
});
const SERIES: Record<string, ReturnType<typeof series>> = {
  [FRIEREN]: series(FRIEREN),
  [ADULT]: series(ADULT, { title: { en: 'Grown-ups' }, contentRating: 'erotica' }),
  [NEVER]: series(NEVER, { title: { en: 'Never' } }, [tag(LOLI, 'Loli')]),
};

const chapter = (n: number, over: Record<string, unknown> = {}, groups = [{ id: 'g1', type: 'scanlation_group', attributes: { name: 'Frieren Scans' } }]) => ({
  id: ch(n),
  type: 'chapter',
  attributes: { volume: '1', chapter: String(n), title: `Chapter ${n}`, translatedLanguage: 'en', externalUrl: null, publishAt: '2023-01-01T00:00:00+00:00', readableAt: '2023-01-01T00:00:00+00:00', pages: 3, ...over },
  relationships: [...groups, { id: FRIEREN, type: 'manga' }],
});
/** 503 chapters, so the list comes in two calls; a few aren't readable. */
const FEED = [
  ...Array.from({ length: 500 }, (_, i) => chapter(i + 1)),
  chapter(501, { externalUrl: 'https://mangaplus.shueisha.co.jp/viewer/1', pages: 0 }, []),
  chapter(502, { readableAt: '2999-01-01T00:00:00+00:00' }),
  chapter(503, { pages: 0 }),
  chapter(504, { isUnavailable: true }),
];

/** A series for the readable checks, its chapters here in English, and the newest MangaDex has in any language. */
interface Shelf {
  manga: ReturnType<typeof series>;
  feed: Array<ReturnType<typeof chapter>>;
  newest: number;
}
const sid = (n: number) => `d0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
/** Hosted chapters by number (null for a oneshot's), and those only on the publisher's site. */
function shelf(n: number, status: string, newest: number, hosted: Array<number | null>, links: number[] = [], over: Record<string, unknown> = {}): Shelf {
  const feed = [
    ...hosted.map((c, i) => chapter(n * 1000 + i, { chapter: c === null ? null : String(c) })),
    ...links.map((c, i) => chapter(n * 1000 + 500 + i, { chapter: String(c), externalUrl: 'https://mangaplus.shueisha.co.jp/viewer/2', pages: 0 }, [])),
  ];
  const manga = series(sid(n), { title: { en: `Series ${n}` }, status, latestUploadedChapter: ch(n * 1000), ...over });
  return { manga, feed, newest };
}
const titles = (body: { items: Array<{ card: { title: string } }> }) => body.items.map((x) => x.card.title);
const ids = (body: { items: Array<{ card: { id: string } }> }) => body.items.map((x) => x.card.id);

const png = (n: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, n]);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1]);

/** What our MangaDex was asked, and how it answers. */
function fakeDex() {
  const calls: Array<{ url: URL; ua: string | null; method: string; body?: string }> = [];
  const state = {
    busy: false,
    brokenNode: false,
    home: 'https://node1.mangadex.network',
    notPicture: false,
    /** Series a search finds instead of the usual three, in order. */
    catalogue: [] as Shelf[],
    /** Series whose chapter index fails. */
    unchecked: new Set<string>(),
    /** How long each API call takes, and the most at once so far. */
    slow: 0,
    most: 0,
    /** API calls to drop as a closed connection would, before answering. */
    drops: 0,
    /** Doujinshi and anthologies, for a search asking for them alone. */
    sides: [] as Array<ReturnType<typeof series>>,
  };
  let going = 0;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const find = (id: string) => state.catalogue.find((x) => x.manga.id === id);
  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    calls.push({ url, ua: headers.get('user-agent'), method: init.method ?? 'GET', body: init.body as string | undefined });
    if (url.host !== 'api.mangadex.org') return answer(url);
    if (state.drops > 0) {
      state.drops--;
      throw new TypeError('fetch failed');
    }
    going++;
    state.most = Math.max(state.most, going);
    try {
      if (state.slow) await new Promise((done) => setTimeout(done, state.slow));
      return answer(url);
    } finally {
      going--;
    }
  }) as typeof globalThis.fetch;
  const answer = (url: URL) => {
    const path = url.pathname;
    if (url.host === 'api.mangadex.org') {
      // Its nginx firewall, as it answers on the real one: some searches turned away whole.
      const title = url.searchParams.get('title') ?? '';
      if (/<(script|svg|style)|etc\/passwd/i.test(title)) return new Response('<html>403 Forbidden</html>', { status: 403, headers: { 'content-type': 'text/html' } });
      if (state.busy) return new Response('{}', { status: 429, headers: { 'x-ratelimit-retry-after': String(Math.floor(Date.now() / 1000) + 2) } });
      if (path === '/manga/tag') return json({ result: 'ok', data: [tag(LOLI, 'Loli'), tag(SHOTA, 'Shota'), tag('t-adv', 'Adventure', 'genre')] });
      if (path === '/manga' && url.searchParams.has('includedTags[]')) {
        return json({ result: 'ok', data: state.sides, total: state.sides.length, limit: 30, offset: 0 });
      }
      if (path === '/manga' && state.catalogue.length) {
        const offset = Number(url.searchParams.get('offset'));
        const limit = Number(url.searchParams.get('limit'));
        const data = state.catalogue.slice(offset, offset + limit).map((x) => x.manga);
        return json({ result: 'ok', data, total: state.catalogue.length, limit, offset });
      }
      if (path === '/manga') {
        const adult = url.searchParams.getAll('contentRating[]').includes('erotica');
        // A series MangaDex should have left out, to check it's left out anyway.
        const data = [SERIES[FRIEREN], SERIES[NEVER], ...(adult ? [SERIES[ADULT]] : [])];
        return json({ result: 'ok', data, total: data.length, limit: 30, offset: 0 });
      }
      let m = /^\/manga\/([0-9a-f-]{36})$/.exec(path);
      if (m) {
        const one = find(m[1])?.manga ?? SERIES[m[1]];
        return one ? json({ result: 'ok', data: one }) : json({ result: 'error' }, 404);
      }
      m = /^\/manga\/([0-9a-f-]{36})\/feed$/.exec(path);
      if (m) {
        const feed = find(m[1])?.feed ?? FEED;
        const offset = Number(url.searchParams.get('offset'));
        const limit = Number(url.searchParams.get('limit'));
        return json({ result: 'ok', data: feed.slice(offset, offset + limit), total: feed.length, limit, offset });
      }
      // Every chapter number in any language, newest first. The usual series has two more than
      // it can read in English: 501, only on the publisher's site, and 502, not readable yet.
      m = /^\/manga\/([0-9a-f-]{36})\/aggregate$/.exec(path);
      if (m) {
        if (state.unchecked.has(m[1])) return json({ result: 'error' }, 500);
        const newest = find(m[1])?.newest ?? 502;
        const chapters: Record<string, { chapter: string; id: string; others: string[]; count: number }> = {};
        for (let n = newest; n >= 1; n--) chapters[String(n)] = { chapter: String(n), id: ch(n), others: [], count: 1 };
        return json({ result: 'ok', volumes: newest ? { none: { volume: 'none', count: newest, chapters } } : [] });
      }
      m = /^\/chapter\/([0-9a-f-]{36})$/.exec(path);
      if (m) return json({ result: 'ok', data: { ...chapter(1), id: m[1], relationships: [{ id: m[1] === ch(999) ? NEVER : FRIEREN, type: 'manga' }] } });
      m = /^\/at-home\/server\/([0-9a-f-]{36})$/.exec(path);
      if (m) {
        const base = state.home;
        // Asked again for a fresh server, it gives the next.
        if (state.brokenNode) state.home = 'https://node2.mangadex.network';
        return json({ result: 'ok', baseUrl: base, chapter: { hash: `hash${m[1].slice(-3)}`, data: ['x1-a.png', 'x2-b.png', 'x3-c.png'], dataSaver: ['x1-a.jpg', 'x2-b.jpg', 'x3-c.jpg'] } });
      }
      return json({ result: 'error' }, 404);
    }
    if (url.host === 'api.mangadex.network' && path === '/report') return json({ result: 'ok' });
    if (url.host.endsWith('.mangadex.network') || url.host === 'uploads.mangadex.org') {
      if (url.host === 'node1.mangadex.network' && state.brokenNode) return new Response('gone', { status: 403 });
      if (state.notPicture) return new Response('<html>nope</html>', { status: 200, headers: { 'x-cache': 'MISS' } });
      if (path.startsWith('/covers/')) return new Response(jpeg, { headers: { 'content-type': 'image/jpeg' } });
      const n = Number(/x(\d)-/.exec(path)?.[1] ?? 0);
      return new Response(png(n), { headers: { 'content-type': 'image/png', 'x-cache': 'HIT' } });
    }
    return new Response('no such host', { status: 502 });
  };
  const asked = (host: string, re: RegExp) => calls.filter((c) => c.url.host === host && re.test(c.url.pathname));
  /** Its searches, but those for doujinshi alone. */
  const searches = () => asked('api.mangadex.org', /^\/manga$/).filter((c) => !c.url.searchParams.has('includedTags[]'));
  return { fetch, calls, state, asked, searches };
}

/** Redis as the server sees it: each answer kept as JSON text, with how long it's kept. */
function fakeRedis() {
  const keys = new Map<string, { text: string; ttl: number }>();
  const store: Store = {
    async get(key) {
      const hit = keys.get(key);
      if (!hit) return undefined;
      return JSON.parse(hit.text);
    },
    async set(key, value, ttl) {
      keys.set(key, { text: JSON.stringify(value), ttl });
    },
  };
  return { store, keys };
}

async function setup(store?: Store, more: Partial<MangaOptions> = {}, uploads: Uploads | null = null) {
  const dex = fakeDex();
  const dir = await mkdtemp(join(tmpdir(), 'breader-manga-'));
  const manga = makeManga({ dir, cacheBytes: 64 * 1024 * 1024, fetch: dex.fetch, pace: { api: [1000, 1000], home: [1000, 1000] }, store, ...more });
  const app = makeApp({ ...deps, manga, uploads });
  const b = browser(undefined, app);
  const r = await b.post('/v1/libraries', { libraryId: crypto.randomUUID(), key: newLibraryKey() });
  expect(r.status).toBe(201);
  return { dex, dir, app, b, manga };
}

describe('MangaDex through the laptop', () => {
  it('says whether it’s on, and is off on a server without it', async () => {
    const { b } = await setup();
    expect((await b.get('/v1/manga')).body).toEqual({ on: true });
    const off = browser(undefined, plainApp);
    expect((await off.get('/v1/manga')).body).toEqual({ on: false });
    const r = await off.get('/v1/manga/search');
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('manga_off');
  });

  it('lets anyone look and read, signed in or not', async () => {
    const { app } = await setup();
    const stranger = browser(undefined, app);
    expect((await stranger.get('/v1/manga/search?q=frieren')).status).toBe(200);
    expect((await stranger.get(`/v1/manga/series/${FRIEREN}/chapters`)).status).toBe(200);
    expect((await stranger.get(`/v1/manga/cover/${FRIEREN}/cover-1.jpg`)).status).toBe(200);
    expect((await stranger.get(`/v1/manga/chapter/${ch(7)}/0`)).status).toBe(200);
  });

  it('searches as itself, leaving out 18+ series unless asked and loli and shota always', async () => {
    const { b, dex } = await setup();
    const r = await b.get('/v1/manga/search?q=frieren&lang=en');
    expect(r.status).toBe(200);
    expect(ids(r.body)).toEqual([FRIEREN]);
    expect(r.body.items[0].kind).toBe('mangadex');
    expect(r.body.items[0].source).toBe('MangaDex');
    expect(r.body.items[0].card).toEqual({
      id: FRIEREN,
      title: 'Sousou no Frieren',
      cover: 'cover-1.jpg',
      rating: 'safe',
      status: 'ongoing',
      year: 2020,
      langs: ['en', 'pt-br'],
      original: 'ja',
      kind: 'manga',
      authors: ['Yamada Kanehito'],
      readIn: 'en',
      side: false,
    });
    const [search] = dex.searches();
    expect(search.ua).toBe(USER_AGENT);
    expect(search.url.searchParams.getAll('contentRating[]')).toEqual(['safe', 'suggestive']);
    expect(search.url.searchParams.getAll('excludedTags[]').sort()).toEqual([LOLI, SHOTA, DOUJINSHI_ID, ANTHOLOGY_ID].sort());
    expect(search.url.searchParams.get('excludedTagsMode')).toBe('OR');
    expect(search.url.searchParams.getAll('availableTranslatedLanguage[]')).toEqual(['en']);
    expect(search.url.searchParams.get('title')).toBe('frieren');
    expect(search.url.searchParams.get('order[relevance]')).toBe('desc');

    const adult = await b.get('/v1/manga/search?adult=1&sort=latest');
    expect(ids(adult.body)).toEqual([FRIEREN, ADULT]);
    const asked = dex.searches().at(-1)!;
    expect(asked.url.searchParams.getAll('contentRating[]')).toEqual(['safe', 'suggestive', 'erotica', 'pornographic']);
    expect(asked.url.searchParams.get('order[latestUploadedChapter]')).toBe('desc');
    expect(asked.url.searchParams.getAll('excludedTags[]')).toContain(LOLI);
  });

  it('takes angle brackets out of a search, and says so when MangaDex turns one away', async () => {
    const { b, dex } = await setup();
    const r = await b.get(`/v1/manga/search?q=${encodeURIComponent('<script>frieren</script>')}`);
    expect(r.status).toBe(200);
    expect(ids(r.body)).toEqual([FRIEREN]);
    const asked = dex.searches();
    expect(asked.map((c) => c.url.searchParams.get('title'))).toEqual(['script frieren /script']);

    // Nothing left once they're out: nothing by that name, and MangaDex isn't asked.
    const empty = await b.get(`/v1/manga/search?q=${encodeURIComponent('<>')}`);
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ items: [], next: null });
    expect(dex.searches()).toHaveLength(1);

    // One its firewall still turns away is said to be that, not MangaDex out of reach.
    const refused = await b.get(`/v1/manga/search?q=${encodeURIComponent('etc/passwd')}`);
    expect(refused.status).toBe(422);
    expect(refused.body).toEqual({ code: 'manga_refused', message: 'MangaDex won’t search for that.' });
  });

  it('leaves doujinshi and anthologies out unless asked, and keeps the two searches apart', async () => {
    const { b, dex } = await setup();
    await b.get('/v1/manga/search?q=frieren');
    const r = await b.get('/v1/manga/search?q=frieren&doujinshi=1');
    expect(r.status).toBe(200);
    const [off, on] = dex.searches();
    expect(off.url.searchParams.getAll('excludedTags[]')).toContain(DOUJINSHI_ID);
    expect(off.url.searchParams.getAll('excludedTags[]')).toContain(ANTHOLOGY_ID);
    // After a search that left them out, the kept never-list still hasn't either tag.
    expect(on.url.searchParams.getAll('excludedTags[]').sort()).toEqual([LOLI, SHOTA].sort());
    expect(on.url.searchParams.get('excludedTagsMode')).toBe('OR');
    expect(dex.asked('api.mangadex.org', /^\/manga\/tag$/)).toHaveLength(1);
  });

  it('shows a doujinshi in a search by name only for its whole name over 90% right', async () => {
    const { b, dex } = await setup();
    const FAN = 'e0000000-0000-4000-8000-000000000001';
    const ANTHOLOGY = 'e0000000-0000-4000-8000-000000000002';
    dex.state.sides = [
      series(FAN, { title: { en: 'Frieren - Fan Book (Doujinshi)' }, altTitles: [] }, [tag(DOUJINSHI_ID, 'Doujinshi', 'format')]),
      series(ANTHOLOGY, { title: { en: 'Frieren Anthology of Many Hands' }, altTitles: [] }, [tag(ANTHOLOGY_ID, 'Anthology', 'format')]),
    ];
    // A loose search: MangaDex's doujinshi asked for apart, none named so whole.
    const loose = await b.get('/v1/manga/search?q=frieren');
    expect(ids(loose.body)).toEqual([FRIEREN]);
    const [side] = dex.asked('api.mangadex.org', /^\/manga$/).filter((c) => c.url.searchParams.has('includedTags[]'));
    expect(side.url.searchParams.getAll('includedTags[]').sort()).toEqual([DOUJINSHI_ID, ANTHOLOGY_ID].sort());
    expect(side.url.searchParams.get('includedTagsMode')).toBe('OR');
    expect(side.url.searchParams.getAll('excludedTags[]')).not.toContain(DOUJINSHI_ID);
    expect(side.url.searchParams.get('title')).toBe('frieren');
    // Its whole name, and one a letter off in 27: after the original.
    const whole = await b.get(`/v1/manga/search?q=${encodeURIComponent('frieren fan book')}`);
    expect(ids(whole.body)).toEqual([FAN]);
    expect(whole.body.items[0].card.side).toBe(true);
    const slip = await b.get(`/v1/manga/search?q=${encodeURIComponent('frieren anthology of many handz')}`);
    expect(ids(slip.body)).toContain(ANTHOLOGY);
    expect(ids(slip.body)).not.toContain(FAN);
    expect(ids(slip.body).at(-1)).toBe(ANTHOLOGY);
    // Only a search's first lot asks for them (a search not asked before, as each is kept).
    const before = dex.asked('api.mangadex.org', /^\/manga$/).length;
    await b.get('/v1/manga/search?q=frieren%20later&next=md:30');
    const later = dex.asked('api.mangadex.org', /^\/manga$/).slice(before);
    expect(later.some((c) => c.url.searchParams.has('includedTags[]'))).toBe(false);
  });

  it('keeps a search a while instead of asking again', async () => {
    const { b, dex } = await setup();
    await b.get('/v1/manga/search?sort=popular');
    await b.get('/v1/manga/search?sort=popular');
    expect(dex.asked('api.mangadex.org', /^\/manga$/)).toHaveLength(1);
    expect(dex.asked('api.mangadex.org', /^\/manga$/)[0].url.searchParams.get('order[followedCount]')).toBe('desc');
  });

  it('shows only series every chapter of can be read here, an ongoing one lacking at most its newest two', async () => {
    const { b, dex } = await setup();
    dex.state.catalogue = [
      shelf(1, 'ongoing', 20, upTo(20)),
      // Its newest two only on the publisher's site.
      shelf(2, 'ongoing', 20, upTo(18), [19, 20]),
      shelf(3, 'ongoing', 20, upTo(17)),
      shelf(4, 'ongoing', 20, upTo(20).filter((n) => n !== 7)),
      shelf(5, 'ongoing', 20, [], upTo(20)),
      shelf(6, 'completed', 19, upTo(19), [], { lastChapter: '20' }),
      // Ended and all here, some chapters twice, an extra half one.
      shelf(7, 'completed', 20, [1, ...upTo(20), 12.5], [1], { lastChapter: '20' }),
      shelf(8, 'completed', 0, [null], [], { lastChapter: '' }),
      // Chapter 5 came in two parts.
      shelf(9, 'ongoing', 10, [1, 2, 3, 4, 5.1, 5.2, 6, 7, 8, 9, 10]),
    ];
    const r = await b.get('/v1/manga/search?lang=en');
    expect(r.status).toBe(200);
    expect(titles(r.body)).toEqual(['Series 1', 'Series 2', 'Series 7', 'Series 8', 'Series 9']);
    expect(r.body.items[0].card.readIn).toBe('en');
    expect(r.body.next).toBeNull();
    expect(dex.asked('api.mangadex.org', /^\/manga$/)[0].url.searchParams.get('limit')).toBe('10');
    // The index of every language's chapters only for series whose own list has no gap.
    const indexed = dex.asked('api.mangadex.org', /\/aggregate$/).map((c) => c.url.pathname.split('/')[2]);
    expect(indexed.sort()).toEqual([sid(1), sid(2), sid(3), sid(7), sid(8), sid(9)].sort());
    // A sheet opened next has its chapters already.
    const feeds = dex.asked('api.mangadex.org', /\/feed$/).length;
    expect((await b.get(`/v1/manga/series/${sid(1)}/chapters?lang=en`)).body.chapters).toHaveLength(20);
    expect(dex.asked('api.mangadex.org', /\/feed$/)).toHaveLength(feeds);
  });

  it('keeps what it found out until the series gets a new upload', async () => {
    const { b, dex } = await setup();
    dex.state.catalogue = [shelf(1, 'ongoing', 20, upTo(20)), shelf(3, 'ongoing', 20, upTo(17))];
    const feeds = () => dex.asked('api.mangadex.org', /\/feed$/).length;
    // Each search its own, so none is answered from what was kept; each a name the series go by.
    expect(titles((await b.get('/v1/manga/search?q=series&lang=en')).body)).toEqual(['Series 1']);
    expect(feeds()).toBe(2);
    await b.get('/v1/manga/search?q=serie&lang=en');
    expect(feeds()).toBe(2);
    // Series 3 caught up, as its newest upload says.
    dex.state.catalogue[1] = shelf(3, 'ongoing', 20, upTo(20), [], { latestUploadedChapter: ch(1) });
    expect(titles((await b.get('/v1/manga/search?q=eries&lang=en')).body)).toEqual(['Series 1', 'Series 3']);
    expect(feeds()).toBe(3);
  });

  it('checks a series in the language it’s read in, when any will do', async () => {
    const { b, dex } = await setup();
    dex.state.catalogue = [shelf(1, 'ongoing', 20, upTo(20)), shelf(2, 'ongoing', 20, upTo(20), [], { availableTranslatedLanguages: ['pt-br', 'es'] })];
    const r = await b.get('/v1/manga/search');
    expect(r.body.items.map((x: { card: { title: string; readIn: string } }) => [x.card.title, x.card.readIn])).toEqual([['Series 1', 'en'], ['Series 2', 'pt-br']]);
    const langs = dex.asked('api.mangadex.org', /\/feed$/).map((c) => c.url.searchParams.get('translatedLanguage[]'));
    expect(langs.sort()).toEqual(['en', 'pt-br']);
  });

  it('reads a series in the first of several languages asked it can be read in', async () => {
    const { b, dex } = await setup();
    dex.state.catalogue = [
      shelf(1, 'ongoing', 20, upTo(20), [], { availableTranslatedLanguages: ['es', 'en'] }),
      shelf(2, 'ongoing', 20, upTo(20), [], { availableTranslatedLanguages: ['pt-br', 'es-la'] }),
    ];
    const r = await b.get('/v1/manga/search?lang=en,es-419');
    expect(r.body.items.map((x: { card: { title: string; readIn: string } }) => [x.card.title, x.card.readIn])).toEqual([['Series 1', 'en'], ['Series 2', 'es-la']]);
    const search = dex.asked('api.mangadex.org', /\/manga$/).find((c) => c.url.searchParams.has('availableTranslatedLanguage[]'));
    expect(search?.url.searchParams.getAll('availableTranslatedLanguage[]')).toEqual(['en', 'es-la']);
  });

  it('never asks MangaDex for a language it has no code for', async () => {
    const { b, dex } = await setup();
    dex.state.catalogue = [shelf(1, 'ongoing', 20, upTo(20))];
    const lists = () => dex.asked('api.mangadex.org', /\/manga$/).filter((c) => c.url.searchParams.has('availableTranslatedLanguage[]'));
    expect(titles((await b.get('/v1/manga/search?lang=ceb')).body)).toEqual([]);
    expect(lists()).toEqual([]);
    expect(titles((await b.get('/v1/manga/search?lang=ceb,en')).body)).toEqual(['Series 1']);
    expect(lists()[0].url.searchParams.getAll('availableTranslatedLanguage[]')).toEqual(['en']);
  });

  it('goes on through MangaDex’s results while none can be read, and says where to carry on', async () => {
    const { b, dex } = await setup();
    const unreadable = Array.from({ length: 160 }, (_, i) => shelf(100 + i, 'ongoing', 20, [], upTo(20)));
    dex.state.catalogue = [...unreadable.slice(0, 23), shelf(1, 'ongoing', 20, upTo(20)), ...unreadable.slice(23)];
    const r = await b.get('/v1/manga/search?lang=en');
    expect(titles(r.body)).toEqual(['Series 1']);
    // Browsing, a lot goes on till it has six series, six of MangaDex's at most.
    expect(r.body.next).toBe('md:60');
    expect(dex.asked('api.mangadex.org', /^\/manga$/).map((c) => c.url.searchParams.get('offset'))).toEqual(['0', '10', '20', '30', '40', '50']);
    // Six lots of nothing: an empty answer, and where to carry on from.
    const more = await b.get('/v1/manga/search?lang=en&next=md:60');
    expect(more.body.items).toEqual([]);
    expect(more.body.next).toBe('md:120');
    const end = await b.get('/v1/manga/search?lang=en&next=md:120');
    expect(end.body.items).toEqual([]);
    expect(end.body.next).toBeNull();
  });

  it('leaves out a series it couldn’t check, without keeping that, and says so when it could check none', async () => {
    const { b, dex } = await setup();
    dex.state.catalogue = [shelf(1, 'ongoing', 20, upTo(20)), shelf(2, 'ongoing', 20, upTo(20))];
    dex.state.unchecked.add(sid(2));
    expect(titles((await b.get('/v1/manga/search?lang=en')).body)).toEqual(['Series 1']);
    dex.state.unchecked.clear();
    expect(titles((await b.get('/v1/manga/search?lang=en')).body)).toEqual(['Series 1', 'Series 2']);

    dex.state.catalogue = [shelf(3, 'ongoing', 20, upTo(20))];
    dex.state.unchecked.add(sid(3));
    const r = await b.get('/v1/manga/search?q=three&lang=en');
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('manga_unreachable');
  });

  it('checks Popular and Updated ahead of readers, one call at a time', async () => {
    const { b, dex, manga } = await setup();
    dex.state.catalogue = [shelf(1, 'ongoing', 20, upTo(20)), shelf(3, 'ongoing', 20, upTo(17))];
    dex.state.slow = 5;
    await manga.warm();
    expect(dex.state.most).toBe(1);
    const orders = dex.asked('api.mangadex.org', /^\/manga$/).map((c) => [...c.url.searchParams.keys()].find((k) => k.startsWith('order[')));
    expect([...new Set(orders)]).toEqual(['order[followedCount]', 'order[latestUploadedChapter]']);
    // Browse as it first opens: all from what was checked.
    const before = dex.calls.length;
    expect(titles((await b.get('/v1/manga/search?lang=en')).body)).toEqual(['Series 1']);
    expect(dex.calls).toHaveLength(before);
  });

  it('tells a series as plain text, with its official links and only web ones', async () => {
    const { b } = await setup();
    const r = await b.get(`/v1/manga/series/${FRIEREN}`);
    expect(r.status).toBe(200);
    expect(r.body.description).toBe('The demon king is dead.\n\nOfficial site');
    expect(r.body.altTitles).toEqual(['Frieren: Beyond Journey’s End', '葬送のフリーレン']);
    expect(r.body.artists).toEqual(['Abe Tsukasa']);
    expect(r.body.page).toBe(`https://mangadex.org/title/${FRIEREN}`);
    expect(r.body.links).toEqual([
      { kind: 'official', label: 'Official English', url: 'https://www.viz.com/frieren' },
      { kind: 'official', label: 'Official original', url: 'https://websunday.net/frieren' },
      { kind: 'info', label: 'AniList', url: 'https://anilist.co/manga/118586' },
      { kind: 'info', label: 'MyAnimeList', url: 'https://myanimelist.net/manga/126287' },
    ]);
    expect(r.body.tags).toEqual([{ name: 'Adventure', group: 'genre' }]);
  });

  it('opens an 18+ series only when asked, and never a loli or shota one', async () => {
    const { b } = await setup();
    const shut = await b.get(`/v1/manga/series/${ADULT}`);
    expect(shut.status).toBe(403);
    expect(shut.body.code).toBe('manga_adult');
    expect((await b.get(`/v1/manga/series/${ADULT}?adult=1`)).status).toBe(200);
    for (const path of [`/v1/manga/series/${NEVER}?adult=1`, `/v1/manga/series/${NEVER}/chapters`, `/v1/manga/cover/${NEVER}/cover-1.jpg`, `/v1/manga/chapter/${ch(999)}/0`]) {
      const r = await b.get(path);
      expect(r.status, path).toBe(404);
      expect(r.body.code).toBe('manga_not_found');
    }
    expect((await b.get('/v1/manga/series/not-an-id')).status).toBe(400);
  });

  it('lists every chapter it can read, credited, in as many calls as it takes', async () => {
    const { b, dex } = await setup();
    const r = await b.get(`/v1/manga/series/${FRIEREN}/chapters?lang=en`);
    expect(r.status).toBe(200);
    expect(r.body.lang).toBe('en');
    expect(r.body.chapters).toHaveLength(501);
    expect(r.body.chapters[0]).toEqual({ id: ch(1), chapter: '1', volume: '1', title: 'Chapter 1', pages: 3, external: null, groups: [{ id: 'g1', name: 'Frieren Scans' }], at: Date.parse('2023-01-01T00:00:00Z') });
    // Read on its publisher's site instead.
    expect(r.body.chapters[500]).toMatchObject({ chapter: '501', pages: 0, external: 'https://mangaplus.shueisha.co.jp/viewer/1', groups: [] });
    const feeds = dex.asked('api.mangadex.org', /\/feed$/);
    expect(feeds.map((c) => c.url.searchParams.get('offset'))).toEqual(['0', '500']);
    expect(feeds[0].url.searchParams.getAll('translatedLanguage[]')).toEqual(['en']);
    expect(feeds[0].url.searchParams.getAll('includes[]')).toEqual(['scanlation_group']);
    await b.get(`/v1/manga/series/${FRIEREN}/chapters?lang=en`);
    expect(dex.asked('api.mangadex.org', /\/feed$/)).toHaveLength(2);
  });

  it('brings pages from MangaDex@Home, reports them, and keeps them on disk', async () => {
    const { b, dex, dir } = await setup();
    await b.get(`/v1/manga/series/${FRIEREN}/chapters?lang=en`);
    const r = await b.get(`/v1/manga/chapter/${ch(7)}/1`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(r.headers.get('cache-control')).toBe('public, max-age=2592000');
    const [img] = dex.asked('node1.mangadex.network', /./);
    expect(img.url.pathname).toBe('/data/hash007/x2-b.png');
    expect(img.ua).toBe(USER_AGENT);
    // Seen in the chapter list, so the chapter's series wasn't asked again.
    expect(dex.asked('api.mangadex.org', /^\/chapter\//)).toHaveLength(0);
    await new Promise((done) => setTimeout(done, 10));
    const [report] = dex.asked('api.mangadex.network', /^\/report$/);
    expect(report.method).toBe('POST');
    expect(JSON.parse(report.body!)).toMatchObject({ url: 'https://node1.mangadex.network/data/hash007/x2-b.png', success: true, bytes: 13, cached: true });

    // Again: from the disk, asking MangaDex nothing.
    const again = await b.get(`/v1/manga/chapter/${ch(7)}/1`);
    expect(again.status).toBe(200);
    expect(dex.asked('node1.mangadex.network', /./)).toHaveLength(1);
    expect((await readdir(dir)).length).toBe(1);

    const saver = await b.get(`/v1/manga/chapter/${ch(7)}/0?saver=1`);
    expect(saver.status).toBe(200);
    expect(dex.asked('node1.mangadex.network', /./).at(-1)!.url.pathname).toBe('/data-saver/hash007/x1-a.jpg');
    // One address for the chapter's pages, kept a while.
    expect(dex.asked('api.mangadex.org', /^\/at-home\//)).toHaveLength(1);
    expect((await b.get(`/v1/manga/chapter/${ch(7)}/3`)).status).toBe(404);
  });

  it('asks for another server when one stops answering', async () => {
    const { b, dex } = await setup();
    dex.state.brokenNode = true;
    const r = await b.get(`/v1/manga/chapter/${ch(8)}/0`);
    expect(r.status).toBe(200);
    expect(dex.asked('api.mangadex.org', /^\/at-home\//)).toHaveLength(2);
    expect(dex.asked('node2.mangadex.network', /./)).toHaveLength(1);
    await new Promise((done) => setTimeout(done, 10));
    expect(dex.asked('api.mangadex.network', /^\/report$/).map((c) => JSON.parse(c.body!).success)).toEqual([false, true]);
    // Not in a list yet: its series was looked up first.
    expect(dex.asked('api.mangadex.org', /^\/chapter\//)).toHaveLength(1);
  });

  it('doesn’t report pages from MangaDex’s own uploads server, and refuses what isn’t a picture', async () => {
    const { b, dex } = await setup();
    dex.state.home = 'https://uploads.mangadex.org';
    expect((await b.get(`/v1/manga/chapter/${ch(9)}/0`)).status).toBe(200);
    await new Promise((done) => setTimeout(done, 10));
    expect(dex.asked('api.mangadex.network', /^\/report$/)).toHaveLength(0);
    dex.state.notPicture = true;
    const r = await b.get(`/v1/manga/chapter/${ch(9)}/1`);
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('manga_unreachable');
  });

  it('brings covers at the size asked, made from MangaDex’s 512, and only cover files', async () => {
    const { b, dex } = await setup();
    const r = await b.get(`/v1/manga/cover/${FRIEREN}/cover-1.jpg?size=256`);
    expect(r.status).toBe(200);
    // Not a whole picture, so it goes as it came rather than as WebP.
    expect(r.headers.get('content-type')).toBe('image/jpeg');
    expect(dex.asked('uploads.mangadex.org', /./)[0].url.pathname).toBe(`/covers/${FRIEREN}/cover-1.jpg.512.jpg`);
    // Asked again by its tag: nothing to send.
    const again = await b.get(`/v1/manga/cover/${FRIEREN}/cover-1.jpg?size=256`, { 'if-none-match': r.headers.get('etag')! });
    expect(again.status).toBe(304);
    expect(dex.asked('uploads.mangadex.org', /./)).toHaveLength(1);
    expect((await b.get(`/v1/manga/cover/${FRIEREN}/..%2F..%2Fetc`)).status).toBe(404);
  });

  it('asks once more when a connection drops, and says when MangaDex can’t be reached', async () => {
    const { b, dex } = await setup();
    dex.state.drops = 1;
    const r = await b.get('/v1/manga/search?q=frieren&lang=en');
    expect(r.status).toBe(200);
    expect(titles(r.body)).toEqual(['Sousou no Frieren']);
    // The first call a search makes, for the tags to leave out.
    expect(dex.asked('api.mangadex.org', /^\/manga\/tag$/)).toHaveLength(2);
    dex.state.drops = 2;
    const gone = await b.get(`/v1/manga/series/${ADULT}?adult=1`);
    expect(gone.status).toBe(503);
    expect(gone.body.code).toBe('manga_unreachable');
  });

  it('waits out MangaDex when it says to slow down', async () => {
    const { b, dex } = await setup();
    dex.state.busy = true;
    const r = await b.get('/v1/manga/search?q=busy');
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('manga_busy');
  });
});

describe('the storage pool before MangaDex', () => {
  it('reads a full size page from the pool, asking MangaDex@Home nothing, and the saver copy from MangaDex', async () => {
    const asked: string[] = [];
    const pooled = async (chapterId: string, n: number) => {
      asked.push(`${chapterId}:${n}`);
      if (n === 1) return { data: poolJpeg(20), type: 'image/jpeg' };
      return null;
    };
    const { b, dex } = await setup(undefined, { pooled });
    const r = await b.get(`/v1/manga/chapter/${ch(7)}/1`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/jpeg');
    expect(dex.asked('node1.mangadex.network', /./)).toHaveLength(0);
    // Not in the pool: from MangaDex.
    expect((await b.get(`/v1/manga/chapter/${ch(7)}/0`)).status).toBe(200);
    expect(dex.asked('node1.mangadex.network', /./)).toHaveLength(1);
    expect((await b.get(`/v1/manga/chapter/${ch(7)}/2?saver=1`)).status).toBe(200);
    expect(asked).toEqual([`${ch(7)}:1`, `${ch(7)}:0`]);
  });

  it('tells the uploads each full size page it served, not the saver copy', async () => {
    const saw: string[] = [];
    const uploads = { saw: async (chapterId: string, n: number) => { saw.push(`${chapterId}:${n}`); } } as unknown as Uploads;
    const { b } = await setup(undefined, {}, uploads);
    await b.get(`/v1/manga/chapter/${ch(7)}/1`);
    await b.get(`/v1/manga/chapter/${ch(7)}/0?saver=1`);
    expect(saw).toEqual([`${ch(7)}:1`]);
  });
});

describe('pages and covers, the same for everyone', () => {
  const ELSEWHERE = 'https://elsewhere.example';
  /** Asked for as Cloudflare, a browser tab or another site would: no cookie, any origin or none. */
  const bare = (app: ReturnType<typeof makeApp>, path: string, headers: Record<string, string> = {}, method = 'GET') =>
    app.request(path, { method, headers });
  /** The headers that let one kept copy serve every reader. */
  const expectPublic = (r: Response) => {
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
    expect(r.headers.get('access-control-allow-credentials')).toBeNull();
    expect(r.headers.get('vary')).toBeNull();
    expect(r.headers.get('set-cookie')).toBeNull();
  };

  it('sends a page to anyone, kept 30 days, the same answer whoever asks', async () => {
    const { app, b } = await setup();
    const path = `/v1/manga/chapter/${ch(7)}/1`;
    const askers: Array<Record<string, string>> = [{}, { origin: ORIGIN }, { origin: ELSEWHERE }, { origin: 'null' }];
    for (const headers of askers) {
      const r = await bare(app, path, headers);
      expect(r.status).toBe(200);
      expect(r.headers.get('cache-control')).toBe('public, max-age=2592000');
      expectPublic(r);
    }
    // Signed in, with its cookie: the very same answer.
    const signedIn = await b.get(path);
    expect(signedIn.status).toBe(200);
    expectPublic(new Response(null, { headers: signedIn.headers }));
    const saver = await bare(app, `/v1/manga/chapter/${ch(7)}/0?saver=1`);
    expect(saver.headers.get('cache-control')).toBe('public, max-age=2592000');
    // HEAD, as a cache may ask.
    const head = await bare(app, path, {}, 'HEAD');
    expect(head.status).toBe(200);
    expectPublic(head);
  });

  it('sends a cover to anyone, kept until it’s due again, and asked after by its tag', async () => {
    const { app } = await setup();
    const path = `/v1/manga/cover/${FRIEREN}/cover-1.jpg?size=256`;
    const r = await bare(app, path, { origin: ELSEWHERE });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toMatch(/^public, max-age=\d+$/);
    expect(Number(r.headers.get('cache-control')!.split('=')[1])).toBeGreaterThanOrEqual(60);
    expectPublic(r);
    const again = await bare(app, path, { 'if-none-match': r.headers.get('etag')! });
    expect(again.status).toBe(304);
    expect(again.headers.get('cache-control')).toBe(r.headers.get('cache-control'));
    expectPublic(again);
  });

  it('never lets an error be kept, and lets any site read what went wrong', async () => {
    const { app, dex } = await setup();
    const cases: Array<[string, number, string]> = [
      [`/v1/manga/chapter/${ch(7)}/3`, 404, 'manga_not_found'],
      [`/v1/manga/chapter/${ch(999)}/0`, 404, 'manga_not_found'],
      ['/v1/manga/chapter/not-an-id/0', 400, 'bad_request'],
      [`/v1/manga/cover/${NEVER}/cover-1.jpg`, 404, 'manga_not_found'],
      [`/v1/manga/cover/${FRIEREN}/cover-1.jpg?size=99`, 400, 'bad_request'],
    ];
    for (const [path, status, code] of cases) {
      const r = await bare(app, path, { origin: ELSEWHERE });
      expect(r.status, path).toBe(status);
      expect(r.headers.get('cache-control'), path).toBe('no-store');
      expectPublic(r);
      const body = (await r.json()) as { code: string };
      expect(body.code, path).toBe(code);
    }
    dex.state.notPicture = true;
    const busy = await bare(app, `/v1/manga/chapter/${ch(9)}/1`);
    expect(busy.status).toBe(503);
    expect(busy.headers.get('cache-control')).toBe('no-store');
    expectPublic(busy);
    // A path past every route, under the public ones: still never kept.
    const none = await bare(app, `/v1/manga/chapter/${ch(7)}/1/more`);
    expect(none.status).toBe(404);
    expect(none.headers.get('cache-control')).toBe('no-store');
  });

  it('keeps an error from being kept where the route had said to keep its answer', async () => {
    const { b } = await setup();
    // The series route says private, max-age=600 before it finds the series is 18+.
    const r = await b.get(`/v1/manga/series/${ADULT}`);
    expect(r.status).toBe(403);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('leaves everything else to the app’s own sites, with their cookie', async () => {
    const { app, b } = await setup();
    const own = await b.get('/v1/manga/search?q=frieren');
    expect(own.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(own.headers.get('access-control-allow-credentials')).toBe('true');
    expect(own.headers.get('vary')).toContain('Origin');
    const other = await bare(app, '/v1/manga/search?q=frieren', { origin: ELSEWHERE });
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
    // Writing to a public path isn't reading it: no open door for another site.
    const post = await bare(app, `/v1/manga/chapter/${ch(7)}/1`, { origin: ELSEWHERE, 'content-type': 'application/json' }, 'POST');
    expect(post.headers.get('access-control-allow-origin')).toBeNull();
    // A preflight is answered as for any other path.
    const pre = await bare(app, `/v1/manga/chapter/${ch(7)}/1`, { origin: ORIGIN, 'access-control-request-method': 'GET' }, 'OPTIONS');
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe(ORIGIN);
  });
});

describe('answers kept in Redis', () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;

  it('keeps each kind of answer as long as its kind keeps, and asks once for two at a time', async () => {
    const redis = fakeRedis();
    const { b, dex } = await setup(redis.store);
    dex.state.catalogue = [shelf(1, 'ongoing', 20, upTo(20))];
    dex.state.slow = 5;
    const [one, two] = await Promise.all([b.get('/v1/manga/search?lang=en'), b.get('/v1/manga/search?lang=en')]);
    expect(titles(one.body)).toEqual(['Series 1']);
    expect(two.body).toEqual(one.body);
    await b.get('/v1/manga/search?lang=en');
    expect(dex.asked('api.mangadex.org', /^\/manga$/)).toHaveLength(1);
    expect(dex.asked('api.mangadex.org', /\/feed$/)).toHaveLength(1);
    expect((await b.get(`/v1/manga/chapter/${ch(1000)}/0`)).status).toBe(200);

    const ttl = (key: string) => redis.keys.get(`manga:v1:${key}`)?.ttl;
    // Lists, series, chapters and verdicts are kept on for three days, given while fetched again (lib/cache.ts).
    expect(ttl('search:en:followedCount:safe:plain:manga+manhwa+manhua:0:')).toBe(72 * HOUR);
    expect(ttl(`series:${sid(1)}`)).toBe(72 * HOUR);
    expect(ttl(`chapters:${sid(1)}:en`)).toBe(72 * HOUR);
    expect(ttl(`readable:${sid(1)}:en`)).toBe(72 * HOUR);
    expect(ttl('tags:never')).toBe(24 * HOUR);
    expect(ttl(`chapter-series:${ch(1000)}`)).toBe(7 * 24 * HOUR);
    expect(ttl(`at-home:${ch(1000)}`)).toBe(10 * MIN);
  });

  it('answers from Redis after a restart, asking MangaDex nothing', async () => {
    const redis = fakeRedis();
    const first = await setup(redis.store);
    first.dex.state.catalogue = [shelf(1, 'ongoing', 20, upTo(20)), shelf(3, 'ongoing', 20, upTo(17))];
    const found = await first.b.get('/v1/manga/search?lang=en');
    expect(titles(found.body)).toEqual(['Series 1']);

    // The server again, its memory empty, and Redis as it was.
    const again = await setup(redis.store);
    again.dex.state.catalogue = first.dex.state.catalogue;
    expect((await again.b.get('/v1/manga/search?lang=en')).body).toEqual(found.body);
    expect((await again.b.get(`/v1/manga/series/${sid(1)}`)).body.title).toBe('Series 1');
    expect((await again.b.get(`/v1/manga/series/${sid(1)}/chapters?lang=en`)).body.chapters).toHaveLength(20);
    expect(again.dex.calls).toHaveLength(0);
  });

  it('answers from MangaDex when Redis can’t be reached, and says so', async () => {
    const warn = vi.spyOn(log, 'warn');
    const redis = connectRedis('redis://127.0.0.1:1');
    try {
      const { b, dex } = await setup(redis);
      dex.state.catalogue = [shelf(1, 'ongoing', 20, upTo(20))];
      const r = await b.get('/v1/manga/search?lang=en');
      expect(r.status).toBe(200);
      expect(titles(r.body)).toEqual(['Series 1']);
      expect((await b.get(`/v1/manga/series/${sid(1)}/chapters?lang=en`)).body.chapters).toHaveLength(20);
      const said = warn.mock.calls.map((c) => String(c[1]));
      expect(said).toContain('Redis isn’t answering, so answers are fetched again instead of kept');
    } finally {
      warn.mockRestore();
      await redis.close();
    }
  });
});

describe('the pace of calls', () => {
  it('starts at most so many in a window, in order', async () => {
    const pace = new Pace(3, 100, 1000);
    const t0 = Date.now();
    const starts: number[] = [];
    await Promise.all(Array.from({ length: 7 }, async () => { await pace.take(); starts.push(Date.now() - t0); }));
    expect(starts.slice(0, 3).every((s) => s < 50)).toBe(true);
    expect(starts[3]).toBeGreaterThanOrEqual(95);
    expect(starts[6]).toBeGreaterThanOrEqual(195);
  });

  it('refuses a turn too far off', async () => {
    const pace = new Pace(1, 1000, 100);
    await pace.take();
    await expect(pace.take()).rejects.toThrow('busy');
  });

  it('runs so many at once', async () => {
    const gate = new Gate(2, 1000);
    let now = 0;
    let most = 0;
    await Promise.all(Array.from({ length: 6 }, () => gate.run(async () => {
      most = Math.max(most, ++now);
      await new Promise((done) => setTimeout(done, 10));
      now--;
    })));
    expect(most).toBe(2);
  });
});

describe('pages on disk', () => {
  it('lets go of those used longest ago once full', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'breader-disk-'));
    const disk = new Disk(dir, 100 * 1024);
    const page = (n: number) => { const b = new Uint8Array(24 * 1024); b.set(png(n)); return b; };
    for (const n of [1, 2, 3, 4]) await disk.put(`p${n}`, page(n));
    await new Promise((done) => setTimeout(done, 5));
    expect(await disk.get('p1')).not.toBeNull();
    await disk.put('p5', page(5));
    expect(await disk.get('p2')).toBeNull();
    expect(await disk.get('p3')).toBeNull();
    expect((await disk.get('p1'))?.type).toBe('image/png');
    expect(disk.size).toEqual({ files: 3, bytes: 3 * 24 * 1024 });
    // Too big a part of the whole to be worth keeping.
    await disk.put('big', new Uint8Array(30 * 1024));
    expect(disk.size.files).toBe(3);
    // Kept across a restart.
    const again = new Disk(dir, 100 * 1024);
    expect((await again.get('p5'))?.data[12]).toBe(5);
    expect(again.size.files).toBe(3);
  });

  it('doesn’t count a quiet read as use, and says when it’s nearly full and when pages go', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'breader-disk-'));
    const warn = vi.spyOn(log, 'warn');
    const disk = new Disk(dir, 100 * 1024);
    const page = (n: number) => { const b = new Uint8Array(24 * 1024); b.set(png(n)); return b; };
    for (const n of [1, 2, 3]) await disk.put(`p${n}`, page(n));
    await new Promise((done) => setTimeout(done, 5));
    // The keeper looking at p1 leaves it the oldest.
    expect(await disk.get('p1', true)).not.toBeNull();
    await disk.put('p4', page(4));
    expect(warn.mock.calls.map((c) => c[1])).toEqual([expect.stringContaining('nearly full')]);
    await disk.put('p5', page(5));
    expect(await disk.has('p1')).toBe(false);
    expect(await disk.has('p2')).toBe(false);
    expect(warn.mock.calls.map((c) => c[1])).toEqual([expect.stringContaining('nearly full'), expect.stringContaining('went')]);
    // Once a day, not with every page.
    await disk.put('p6', page(6));
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('forgets a file that isn’t a picture any more', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'breader-disk-'));
    const disk = new Disk(dir, 1024 * 1024);
    await disk.put('p', png(1));
    const [name] = await readdir(dir);
    await writeFile(join(dir, name), 'not a picture at all');
    const again = new Disk(dir, 1024 * 1024);
    expect(await again.get('p')).toBeNull();
    expect(await readdir(dir)).toEqual([]);
  });
});

describe('descriptions', () => {
  it('reads as plain text', () => {
    expect(plain('**Bold** and *soft*, [a link](https://x.y) and [b]BB[/b].\r\n\r\n\r\n# Heading\n___\nEnd &amp; more')).toBe(
      'Bold and soft, a link and BB.\n\nHeading\n\nEnd & more',
    );
  });
});
