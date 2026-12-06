import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MalCards, TrackerList } from '@breader/shared';
import { makeApp } from '../src/app.ts';
import { makeManga } from '../src/manga/index.ts';
import { deps } from './helpers.ts';

/*
 * A reader's list on AniList or MyAnimeList, read by their user name to bring it in: an AniList and
 * a MyAnimeList of our own answer as the real ones do (their shapes checked against the live sites
 * on 2026-12-04).
 */

const media = (id: number, english: string | null, over: Record<string, unknown> = {}) => ({
  id,
  idMal: id + 1000,
  type: 'MANGA',
  format: 'MANGA',
  status: 'RELEASING',
  countryOfOrigin: 'JP',
  isAdult: false,
  title: { romaji: `Romaji ${id}`, english, native: null },
  synonyms: [],
  coverImage: { extraLarge: `https://s4.anilist.co/${id}.jpg`, large: null },
  startDate: { year: 2010 },
  tags: [],
  ...over,
});

const BERSERK = media(30002, 'Berserk');
const DRESS = media(101583, 'My Dress-Up Darling', { chapters: 119 });
const NOVEL = media(5, 'A Novel', { format: 'NOVEL' });
const NEVER = media(9, 'Never', { tags: [{ name: 'Lolicon' }] });

type Gql = { query: string; variables: Record<string, unknown> };
type Answer = (body: Gql) => { status?: number; json: unknown };

async function listsApp(opts: { anilist?: Answer; mal?: (url: URL) => { status?: number; json: unknown }; malClientId?: string } = {}) {
  const gql: Gql[] = [];
  const malAsked: URL[] = [];
  const malHeaders: Headers[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch = (async (url: string | URL, init?: RequestInit) => {
    const at = new URL(String(url));
    if (at.host === 'api.myanimelist.net') {
      malAsked.push(at);
      malHeaders.push(new Headers(init?.headers));
      const r = opts.mal?.(at) ?? { json: { data: [] } };
      return json(r.json, r.status);
    }
    if (String(url) !== 'https://graphql.anilist.co') throw new Error(`nothing else is asked: ${String(url)}`);
    const body = JSON.parse(String(init?.body)) as Gql;
    gql.push(body);
    const r = opts.anilist?.(body) ?? { json: { data: { Page: { media: [] } } } };
    return json(r.json, r.status);
  }) as typeof globalThis.fetch;
  const dir = await mkdtemp(join(tmpdir(), 'breader-lists-'));
  const manga = makeManga({ dir, cacheBytes: 1024 * 1024, fetch, malClientId: opts.malClientId, pace: { api: [1000, 1000], home: [1000, 1000] } });
  const app = makeApp({ ...deps, manga });
  const get = async <T>(path: string) => {
    const res = await app.request(`/v1/manga${path}`);
    return { status: res.status, body: (await res.json()) as T & { code?: string; message?: string }, cache: res.headers.get('cache-control') };
  };
  return { gql, malAsked, malHeaders, get };
}

/** AniList's answer for a reader's list: their lists, each with its entries. */
const collection = (lists: unknown[], hasNextChunk = false) => ({ json: { data: { MediaListCollection: { hasNextChunk, lists } } } });

describe('reading a reader’s AniList list', () => {
  it('gives each series once, with where it is on the list and how far they read, novels and custom lists left out', async () => {
    const { gql, get } = await listsApp({
      anilist: () =>
        collection([
          { isCustomList: false, entries: [{ status: 'CURRENT', progress: 120, updatedAt: 1_764_000_000, media: BERSERK }, { status: 'COMPLETED', progress: 119, media: DRESS }] },
          { isCustomList: false, entries: [{ status: 'PLANNING', progress: 0, media: NOVEL }, { status: 'PAUSED', progress: 3, media: NEVER }] },
          // A list of their own holds the same series again.
          { isCustomList: true, entries: [{ status: 'CURRENT', progress: 120, media: BERSERK }] },
        ]),
    });
    const r = await get<TrackerList>('/lists/anilist/Reader_1');
    expect(r.status).toBe(200);
    expect(r.cache).toBe('private, no-store');
    expect(r.body.entries.map((e) => [e.id, e.title, e.status, e.chapters, e.of, e.at])).toEqual([
      [30002, 'Berserk', 'reading', 120, null, 1_764_000_000_000],
      [101583, 'My Dress-Up Darling', 'completed', 119, 119, null],
    ]);
    expect(r.body.entries[0].card).toMatchObject({ id: 30002, title: 'Berserk', kind: 'manga', adult: false });
    expect(gql).toHaveLength(1);
    expect(gql[0].variables).toEqual({ user: 'Reader_1', chunk: 1 });
    expect(gql[0].query).toContain('MediaListCollection(userName: $user, type: MANGA');
    expect(gql[0].query).toContain('...card chapters');
    expect(gql[0].query).toContain('updatedAt');
  });

  it('counts rereading as reading, and a series on two of their lists once', async () => {
    const { get } = await listsApp({
      anilist: () =>
        collection([
          { isCustomList: false, entries: [{ status: 'REPEATING', progress: 40, media: BERSERK }] },
          { isCustomList: false, entries: [{ status: 'DROPPED', progress: 2, media: BERSERK }, { status: 'DROPPED', progress: null, media: DRESS }] },
        ]),
    });
    const r = await get<TrackerList>('/lists/anilist/someone');
    expect(r.body.entries.map((e) => [e.title, e.status, e.chapters])).toEqual([
      ['Berserk', 'reading', 40],
      ['My Dress-Up Darling', 'dropped', 0],
    ]);
  });

  it('reads a long list a chunk at a time until AniList says it has no more', async () => {
    const { gql, get } = await listsApp({
      anilist: (b) => {
        if (b.variables.chunk === 1) return collection([{ isCustomList: false, entries: [{ status: 'CURRENT', progress: 1, media: BERSERK }] }], true);
        return collection([{ isCustomList: false, entries: [{ status: 'CURRENT', progress: 2, media: DRESS }] }]);
      },
    });
    const r = await get<TrackerList>('/lists/anilist/longlist');
    expect(r.body.entries.map((e) => e.title)).toEqual(['Berserk', 'My Dress-Up Darling']);
    expect(gql.map((b) => b.variables.chunk)).toEqual([1, 2]);
  });

  it('says there’s no public list for a user AniList doesn’t have, or one kept private', async () => {
    const { get } = await listsApp({
      anilist: () => ({ status: 404, json: { errors: [{ message: 'User not found', status: 404 }], data: { MediaListCollection: null } } }),
    });
    const r = await get<TrackerList>('/lists/anilist/nobody');
    expect(r.status).toBe(404);
    expect(r.body.code).toBe('list_not_found');
    expect(r.body.message).toBe('No public list by that name.');
    const hidden = await listsApp({
      anilist: () => ({ status: 403, json: { errors: [{ message: 'Private User', status: 403 }], data: { MediaListCollection: null } } }),
    });
    const p = await hidden.get<TrackerList>('/lists/anilist/private_user');
    expect(p.status).toBe(404);
    expect(p.body.code).toBe('list_not_found');
  });

  it('takes a 403 anywhere but a reader’s list as AniList away, never as a series it hasn’t got', async () => {
    let shut = true;
    const { gql, get } = await listsApp({
      anilist: () => {
        if (shut) return { status: 403, json: { errors: [{ message: 'Forbidden', status: 403 }], data: null } };
        return { json: { data: { Media: BERSERK } } };
      },
    });
    const away = await get<{ about: unknown }>('/anilist/find?title=Berserk');
    expect(away.status).toBe(503);
    expect(away.body.code).toBe('anilist_refused');
    shut = false;
    const back = await get<{ about: { id: number } | null }>('/anilist/find?title=Berserk');
    expect(back.status).toBe(200);
    expect(back.body.about?.id).toBe(30002);
    expect(gql).toHaveLength(2);
  });

  it('refuses a user name neither site could have, asking no one', async () => {
    const { gql, malAsked, get } = await listsApp({ malClientId: 'client' });
    for (const name of ['a', 'x'.repeat(21), 'two%20words', 'semi%3Bcolon', '%E2%9C%93']) {
      const r = await get(`/lists/anilist/${name}`);
      expect(r.status, name).toBe(400);
    }
    expect((await get('/lists/kitsu/someone')).status).toBe(400);
    expect(gql).toHaveLength(0);
    expect(malAsked).toHaveLength(0);
  });
});

describe('reading a reader’s MyAnimeList list', () => {
  const item = (id: number, title: string, status: string, read: number, more: Record<string, unknown> = {}, of = 0) => ({
    node: { id, title, media_type: 'manga', main_picture: {}, num_chapters: of },
    list_status: { status, num_chapters_read: read, is_rereading: false, ...more },
  });

  it('asks with Breader’s client id and gives each series, novels left out, for AniList to fill in', async () => {
    const { malAsked, malHeaders, get } = await listsApp({
      malClientId: 'the-client-id',
      mal: () => ({
        json: {
          data: [
            item(2, 'Berserk', 'reading', 120, { updated_at: '2025-11-24T16:00:00+00:00' }),
            item(8, 'Odd time', 'reading', 1, { updated_at: 'not a time' }),
            item(3, 'Some Novel', 'reading', 4),
            item(4, 'Waiting', 'plan_to_read', 0),
            item(5, 'Held', 'on_hold', 9),
            item(6, 'Again', 'completed', 50, { is_rereading: true }, 50),
            item(7, 'Gone', 'dropped', 1),
          ].map((x) => (x.node.id === 3 ? { ...x, node: { ...x.node, media_type: 'light_novel' } } : x)),
          paging: {},
        },
      }),
    });
    const r = await get<TrackerList>('/lists/mal/Reader-1');
    expect(r.status).toBe(200);
    expect(r.body.entries.map((e) => [e.id, e.title, e.status, e.chapters, e.of, e.at, e.card])).toEqual([
      [2, 'Berserk', 'reading', 120, null, Date.parse('2025-11-24T16:00:00Z'), null],
      [8, 'Odd time', 'reading', 1, null, null, null],
      [4, 'Waiting', 'planning', 0, null, null, null],
      [5, 'Held', 'paused', 9, null, null, null],
      [6, 'Again', 'reading', 50, 50, null, null],
      [7, 'Gone', 'dropped', 1, null, null, null],
    ]);
    expect(malAsked[0].pathname).toBe('/v2/users/Reader-1/mangalist');
    expect(malAsked[0].searchParams.get('fields')).toBe('list_status,media_type,num_chapters');
    expect(malAsked[0].searchParams.get('nsfw')).toBe('true');
    expect(malHeaders[0].get('x-mal-client-id')).toBe('the-client-id');
  });

  it('follows its next pages, but only on MyAnimeList itself', async () => {
    const { malAsked, get } = await listsApp({
      malClientId: 'client',
      mal: (url) => {
        if (!url.searchParams.get('offset')) return { json: { data: [item(2, 'One', 'reading', 1)], paging: { next: 'https://api.myanimelist.net/v2/users/r/mangalist?offset=1000&limit=1000' } } };
        return { json: { data: [item(3, 'Two', 'reading', 2)], paging: { next: 'https://elsewhere.example/v2/next' } } };
      },
    });
    const r = await get<TrackerList>('/lists/mal/r1');
    expect(r.body.entries.map((e) => e.title)).toEqual(['One', 'Two']);
    expect(malAsked.map((u) => u.searchParams.get('offset'))).toEqual([null, '1000']);
  });

  it('says there’s no public list for a user it doesn’t have, or one kept private', async () => {
    for (const status of [404, 403]) {
      const { get } = await listsApp({ malClientId: 'client', mal: () => ({ status, json: { error: 'not_found' } }) });
      const r = await get('/lists/mal/nobody');
      expect(r.status, String(status)).toBe(404);
      expect(r.body.code).toBe('list_not_found');
    }
  });

  it('says it can’t reach MyAnimeList when it fails, and that it’s off without a client id', async () => {
    const down = await listsApp({ malClientId: 'client', mal: () => ({ status: 500, json: {} }) });
    const r = await down.get('/lists/mal/someone');
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('mal_unreachable');
    const off = await listsApp();
    const o = await off.get('/lists/mal/someone');
    expect(o.status).toBe(503);
    expect(o.body.code).toBe('mal_off');
    expect(off.malAsked).toHaveLength(0);
  });

  it('takes 30 lookups a minute from one network', async () => {
    const { get } = await listsApp({ malClientId: 'client' });
    for (let i = 0; i < 30; i += 1) expect((await get('/lists/mal/someone')).status).toBe(200);
    const r = await get('/lists/mal/someone');
    expect(r.status).toBe(429);
    expect(r.body.code).toBe('too_many');
  });

  it('waits as MyAnimeList says after too many calls, asking it nothing meanwhile', async () => {
    const busy = await listsApp({ malClientId: 'client', mal: () => ({ status: 429, json: {} }) });
    const r = await busy.get('/lists/mal/someone');
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('mal_busy');
    const again = await busy.get('/lists/mal/someone');
    expect(again.body.code).toBe('mal_busy');
    expect(busy.malAsked).toHaveLength(1);
  });
});

describe('AniList’s cards for MyAnimeList ids', () => {
  it('asks AniList for them in one call and gives each by its MyAnimeList id, novels and tags no one sees left out', async () => {
    const { gql, get } = await listsApp({ anilist: () => ({ json: { data: { Page: { media: [BERSERK, NOVEL, NEVER, media(77, null, { idMal: null })] } } } }) });
    const r = await get<MalCards>('/anilist/mal?ids=31002,1005,1009,31002');
    expect(r.status).toBe(200);
    expect(Object.keys(r.body.cards)).toEqual(['31002']);
    expect(r.body.cards['31002']).toMatchObject({ id: 30002, title: 'Berserk' });
    expect(gql).toHaveLength(1);
    expect(gql[0].variables).toEqual({ ids: [31002, 1005, 1009] });
    expect(gql[0].query).toContain('idMal_in: $ids');
  });

  it('takes 50 ids at most, and only ids', async () => {
    const { gql, get } = await listsApp();
    const fifty = Array.from({ length: 50 }, (_, i) => i + 1).join(',');
    expect((await get(`/anilist/mal?ids=${fifty}`)).status).toBe(200);
    expect((await get(`/anilist/mal?ids=${fifty},51`)).status).toBe(400);
    expect((await get('/anilist/mal?ids=1,x')).status).toBe(400);
    expect((await get('/anilist/mal')).status).toBe(400);
    expect(gql).toHaveLength(1);
  });
});

describe('AniList’s cards for AniList ids (a MangaBaka list)', () => {
  it('asks AniList in one call and gives each by its id, novels and tags no one sees left out', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'breader-lists-'));
    const gql: Gql[] = [];
    const fetch = (async (_url: string | URL, init?: RequestInit) => {
      gql.push(JSON.parse(String(init?.body)) as Gql);
      const body = { data: { Page: { media: [BERSERK, NOVEL, NEVER, DRESS] } } };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof globalThis.fetch;
    const manga = makeManga({ dir, cacheBytes: 1024 * 1024, fetch, pace: { api: [1000, 1000], home: [1000, 1000] } });
    const cards = await manga.anilist.byIds([30002, 5, 9, 101583]);
    expect(Object.keys(cards).sort()).toEqual(['101583', '30002']);
    expect(cards['30002']).toMatchObject({ id: 30002, title: 'Berserk' });
    expect(gql).toHaveLength(1);
    expect(gql[0].variables).toEqual({ ids: [30002, 5, 9, 101583] });
    expect(gql[0].query).toContain('id_in: $ids');
    expect(await manga.anilist.byIds([])).toEqual({});
    expect(gql).toHaveLength(1);
  });
});
