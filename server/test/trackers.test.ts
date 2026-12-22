import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { chaptersRead, type AniCard, type ListStatus, type SyncTracker } from '@breader/shared';
import { makeApp } from '../src/app.ts';
import { ApiError } from '../src/lib/errors.ts';
import { returnsHome } from '../src/routes/trackers.ts';
import { idIn, idsOf, sameName, type IdHands } from '../src/trackers/ids.ts';
import { bakaEntries } from '../src/trackers/bakaList.ts';
import { accessFor, keepLink, workingLink } from '../src/trackers/links.ts';
import { heardOn, statusOf, writeFor } from '../src/trackers/plan.ts';
import { Rests } from '../src/trackers/rests.ts';
import { renewDue, runTrackers } from '../src/trackers/run.ts';
import { bakaChapters, makeAniListSite, makeMalSite, makeMangaBakaSite, NoSuchSeries, SeriesRefused, SiteAway, SiteBusy, TokenGone, type BakaListed, type Entry, type MangaBakaSite, type Site, type Tokens } from '../src/trackers/sites.ts';
import { book, browser, deps, env, primary, push } from './helpers.ts';

/*
 * AniList, MyAnimeList and MangaBaka connected in Settings: the rules for what a list is sent, the
 * sites as their APIs answer (shapes from docs.anilist.co, myanimelist.net/apiconfig/references and
 * mangabaka.org/api.json), the routes, the run that keeps each list where the reader is, and asking
 * for another tracker.
 */

/** A place in chapter `chapter`, as the reader keeps it. */
const at = (chapter: number, progress = 0.5) => ({ pos: { section: 0, block: (chapter * 100 + 1) * 1000, offset: 0 }, progress, line: '' });

describe('what a list is sent', () => {
  it('counts the chapters before the one the mark is in, or that one too at the series’ end', () => {
    expect(chaptersRead(undefined)).toBe(0);
    expect(chaptersRead({ progress: 0.2 })).toBe(0);
    expect(chaptersRead(at(1))).toBe(0);
    expect(chaptersRead(at(5))).toBe(4);
    expect(chaptersRead(at(10.5))).toBe(10);
    expect(chaptersRead(at(12, 1))).toBe(12);
    expect(chaptersRead(at(12.5, 1))).toBe(12);
  });

  it('puts a series where the reader has it, and reading once a chapter is read', () => {
    expect(statusOf(null, 0, null)).toBe('planning');
    expect(statusOf('paused', 0, null)).toBe('paused');
    expect(statusOf(null, 3, null)).toBe('reading');
    expect(statusOf('planning', 3, null)).toBe('reading');
    expect(statusOf('completed', 3, null)).toBe('completed');
    expect(statusOf('dropped', 3, null)).toBe('dropped');
    // Read further since the list last heard: being read again.
    expect(statusOf('paused', 4, { read: 3, status: 'paused' })).toBe('reading');
    expect(statusOf('paused', 3, { read: 3, status: 'paused' })).toBe('paused');
  });

  const spot = (entry: Entry | null, of: number | null = null) => ({ entry, of });

  it('goes by the list itself where nothing was sent to it yet', () => {
    const heard = heardOn(spot({ progress: 3, status: 'paused', rereading: false }));
    expect(statusOf('paused', 4, heard)).toBe('reading');
    expect(statusOf('dropped', 3, heard)).toBe('dropped');
    expect(statusOf('paused', 4, heardOn(spot(null)))).toBe('paused');
  });

  it('adds a missing series only with Sync all', () => {
    expect(writeFor(3, 'reading', spot(null), false)).toBeNull();
    expect(writeFor(3, 'reading', spot(null), true)).toEqual({ progress: 3, status: 'reading', rereading: false });
  });

  it('never sets a list back, nor writes what it already says', () => {
    expect(writeFor(3, 'reading', spot({ progress: 5, status: 'reading', rereading: false }), true)).toBeNull();
    expect(writeFor(3, 'reading', spot({ progress: 3, status: 'reading', rereading: false }), true)).toBeNull();
    expect(writeFor(3, 'reading', spot({ progress: 3, status: 'completed', rereading: false }), true)).toBeNull();
    expect(writeFor(4, 'reading', spot({ progress: 3, status: 'reading', rereading: false }), true)).toEqual({ progress: 4, status: 'reading', rereading: false });
  });

  it('leaves a list it has not read past as the reader has it there', () => {
    for (const status of ['reading', 'paused', 'dropped'] as const) {
      expect(writeFor(0, statusOf(null, 0, null), spot({ progress: 0, status, rereading: false }), false)).toBeNull();
      expect(writeFor(5, statusOf(null, 5, null), spot({ progress: 5, status, rereading: false }), true)).toBeNull();
    }
    expect(writeFor(0, 'planning', spot({ progress: 0, status: 'reading', rereading: true }), true)).toBeNull();
    expect(writeFor(5, 'reading', spot({ progress: 5, status: 'reading', rereading: true }), true)).toBeNull();
    // Read further, the list moves on.
    expect(writeFor(6, statusOf(null, 6, null), spot({ progress: 5, status: 'paused', rereading: false }), true)).toEqual({ progress: 6, status: 'reading', rereading: false });
  });

  it('completes a list the reader marked finished, at the list’s own chapter if further', () => {
    expect(writeFor(5, 'completed', spot({ progress: 5, status: 'reading', rereading: false }), true)).toEqual({ progress: 5, status: 'completed', rereading: false });
    expect(writeFor(3, 'completed', spot({ progress: 7, status: 'paused', rereading: true }), true)).toEqual({ progress: 7, status: 'completed', rereading: false });
    expect(writeFor(3, 'completed', spot({ progress: 7, status: 'completed', rereading: false }), true)).toBeNull();
    expect(writeFor(8, 'completed', spot({ progress: 7, status: 'reading', rereading: false }), true)).toEqual({ progress: 8, status: 'completed', rereading: false });
  });

  it('counts an extra with no number as the numbered chapters read before it', () => {
    expect(chaptersRead({ pos: { block: 0 }, progress: 0.4, chapters: 12 })).toBe(12);
    expect(chaptersRead({ pos: { block: 0 }, progress: 1, chapters: 12 })).toBe(12);
    expect(chaptersRead({ pos: { block: 0 }, progress: 0.4 })).toBe(0);
    expect(chaptersRead({ pos: { block: 0 }, chapters: -3 })).toBe(0);
    expect(chaptersRead({ progress: 1, chapters: 4.7 })).toBe(4);
  });

  it('completes a series read to its last chapter, and keeps a reread one', () => {
    expect(writeFor(10, 'reading', spot({ progress: 9, status: 'reading', rereading: false }, 10), true)?.status).toBe('completed');
    expect(writeFor(4, 'reading', spot({ progress: 3, status: 'reading', rereading: true }, 10), true)).toEqual({ progress: 4, status: 'reading', rereading: true });
    expect(writeFor(10, 'reading', spot({ progress: 3, status: 'reading', rereading: true }, 10), true)).toEqual({ progress: 10, status: 'completed', rereading: false });
  });
});

describe('finding a series’ ids', () => {
  it('reads the id in a link to either site', () => {
    expect(idIn('https://anilist.co/manga/30002/Berserk', 'anilist')).toBe(30002);
    expect(idIn('https://myanimelist.net/manga/2/Berserk', 'mal')).toBe(2);
    expect(idIn('https://www.myanimelist.net/manga/2', 'mal')).toBe(2);
    expect(idIn('https://myanimelist.net/manga/2', 'anilist')).toBeNull();
    expect(idIn('https://evil.example/anilist.co/manga/1', 'anilist')).toBeNull();
  });

  it('takes a name only when it’s AniList’s whole name', () => {
    expect(sameName('Berserk', ['Berserk', 'ベルセルク'])).toBe(true);
    expect(sameName('Berserk: Prototype', ['Berserk'])).toBe(false);
    expect(sameName('', ['Berserk'])).toBe(false);
  });

  const hands = (over: Partial<IdHands> = {}): IdHands & { asked: string[] } => {
    const asked: string[] = [];
    return {
      asked,
      async mangadexLinks(id) {
        asked.push(`md:${id}`);
        return [];
      },
      async findByName(title) {
        asked.push(`name:${title}`);
        return null;
      },
      async malIdOf(id) {
        asked.push(`mal:${id}`);
        return id + 1000;
      },
      ...over,
    };
  };

  it('takes both from MangaDex’s links when it names them', async () => {
    const h = hands({
      async mangadexLinks() {
        return [{ site: 'al', url: 'https://anilist.co/manga/7' }, { site: 'mal', url: 'https://myanimelist.net/manga/70' }] as never;
      },
    });
    const md = randomUUID();
    expect(await idsOf(`mangadex:${md}:en`, 'Seven', h)).toEqual({ anilist: 7, mal: 70 });
    expect(h.asked).toEqual([]);
  });

  it('else goes by AniList’s series of the same name, and asks it for the MyAnimeList id', async () => {
    const h = hands({
      async findByName() {
        return { id: 9, names: ['Nine Lives'] };
      },
    });
    expect(await idsOf(`mangadex:${randomUUID()}:en`, 'Nine Lives', h)).toEqual({ anilist: 9, mal: 1009 });
    expect(await idsOf('sw:1:abc', 'Nine Lives (Official)', h)).toEqual({ anilist: null, mal: null });
  });
});

type Call = { url: string; init: RequestInit };
const answer = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function fakeFetch(reply: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetch = (async (url: string | URL, init: RequestInit = {}) => {
    const call = { url: String(url), init };
    calls.push(call);
    return reply(call);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

const fast: [number, number] = [1000, 1000];
const gqlOf = (call: Call) => JSON.parse(String(call.init.body)) as { query: string; variables: Record<string, unknown> };

describe('AniList as a login sees it', () => {
  it('swaps a code for a year-long token and asks who the user is', async () => {
    const f = fakeFetch((call) => {
      if (call.url.endsWith('/oauth/token')) return answer({ access_token: 'tok', token_type: 'Bearer' });
      return answer({ data: { Viewer: { name: 'reader1' } } });
    });
    const site = makeAniListSite({ clientId: '1', clientSecret: 's', fetch: f.fetch, pace: fast });
    const tokens = await site.exchange('code', 'https://breader.site/anilist');
    expect(tokens.access).toBe('tok');
    expect(tokens.refresh).toBeNull();
    expect(tokens.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 360 * 86_400_000);
    expect(JSON.parse(String(f.calls[0].init.body))).toMatchObject({ grant_type: 'authorization_code', code: 'code', redirect_uri: 'https://breader.site/anilist' });
    expect(await site.viewer('tok')).toBe('reader1');
    expect(new Headers(f.calls[1].init.headers).get('authorization')).toBe('Bearer tok');
  });

  it('reads a series on the list, a reread as reading, and writes one back', async () => {
    const f = fakeFetch((call) => {
      const { query } = gqlOf(call);
      if (query.includes('SaveMediaListEntry')) return answer({ data: { SaveMediaListEntry: { id: 1 } } });
      return answer({ data: { Media: { chapters: 40, mediaListEntry: { status: 'REPEATING', progress: 12 } } } });
    });
    const site = makeAniListSite({ clientId: '1', clientSecret: 's', fetch: f.fetch, pace: fast });
    expect(await site.spot('tok', 5)).toEqual({ entry: { progress: 12, status: 'reading', rereading: true }, of: 40 });
    await site.save('tok', 5, 13, 'reading', true);
    expect(gqlOf(f.calls[1]).variables).toEqual({ id: 5, progress: 13, status: 'REPEATING' });
    await site.save('tok', 5, 40, 'completed', false);
    expect(gqlOf(f.calls[2]).variables).toEqual({ id: 5, progress: 40, status: 'COMPLETED' });
  });

  it('tells a series not on the list, one it doesn’t have, a taken-back login and a busy site apart', async () => {
    let reply: Response = answer({ data: { Media: { chapters: null, mediaListEntry: null } } });
    const f = fakeFetch(() => reply);
    const site = makeAniListSite({ clientId: '1', clientSecret: 's', fetch: f.fetch, pace: fast });
    expect(await site.spot('tok', 5)).toEqual({ entry: null, of: null });
    reply = answer({ data: { Media: null }, errors: [{ status: 404, message: 'Not Found.' }] }, 404);
    await expect(site.spot('tok', 5)).rejects.toBeInstanceOf(NoSuchSeries);
    reply = answer({ errors: [{ status: 400, message: 'Invalid token' }] }, 400);
    await expect(site.spot('tok', 5)).rejects.toBeInstanceOf(TokenGone);
    reply = answer({ errors: [{ status: 401, message: 'Unauthorized.' }] }, 401);
    await expect(site.viewer('tok')).rejects.toBeInstanceOf(TokenGone);
    reply = answer({}, 500);
    const down = await site.spot('tok', 5).catch((err: unknown) => err);
    expect(down).toBeInstanceOf(SiteAway);
    expect(down).not.toBeInstanceOf(SiteBusy);
    reply = answer({}, 429, { 'retry-after': '60' });
    await expect(site.spot('tok', 5)).rejects.toBeInstanceOf(SiteBusy);
    // Held for the rest of the minute it asked: no call goes out meanwhile.
    const before = f.calls.length;
    await expect(site.spot('tok', 5)).rejects.toBeInstanceOf(SiteBusy);
    expect(f.calls.length).toBe(before);
  });

  it('says a refused code is a bad login, and a site that doesn’t answer is away', async () => {
    const refused = makeAniListSite({ clientId: '1', clientSecret: 's', fetch: fakeFetch(() => answer({ error: 'invalid_request' }, 400)).fetch, pace: fast });
    await expect(refused.exchange('code', 'https://breader.site/anilist')).rejects.toBeInstanceOf(TokenGone);
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof globalThis.fetch;
    const away = makeAniListSite({ clientId: '1', clientSecret: 's', fetch: down, pace: fast });
    await expect(away.exchange('code', 'https://breader.site/anilist')).rejects.toBeInstanceOf(SiteAway);
  });
});

describe('MyAnimeList as a login sees it', () => {
  it('swaps a code with its verifier for tokens, and renews them', async () => {
    const f = fakeFetch(() => answer({ access_token: 'a1', refresh_token: 'r1', expires_in: 3600, token_type: 'Bearer' }));
    const site = makeMalSite({ clientId: 'id', clientSecret: 'secret', fetch: f.fetch, pace: fast });
    const tokens = await site.exchange('code', 'https://breader.site/mal', 'v'.repeat(43));
    expect(tokens.access).toBe('a1');
    expect(tokens.refresh).toBe('r1');
    expect(Math.abs(tokens.expiresAt!.getTime() - (Date.now() + 3_600_000))).toBeLessThan(5000);
    const form = new URLSearchParams(String(f.calls[0].init.body));
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code_verifier')).toBe('v'.repeat(43));
    expect(form.get('client_secret')).toBe('secret');
    await site.renew('r1');
    expect(new URLSearchParams(String(f.calls[1].init.body)).get('refresh_token')).toBe('r1');
  });

  it('refuses a code with no verifier without asking', async () => {
    const f = fakeFetch(() => answer({}));
    const site = makeMalSite({ clientId: 'id', clientSecret: 'secret', fetch: f.fetch, pace: fast });
    await expect(site.exchange('code', 'https://breader.site/mal')).rejects.toBeInstanceOf(TokenGone);
    expect(f.calls).toEqual([]);
  });

  it('reads and writes a series on the list', async () => {
    const f = fakeFetch((call) => {
      if (call.init.method === 'PATCH') return answer({ status: 'reading' });
      return answer({ id: 2, num_chapters: 0, my_list_status: { status: 'on_hold', num_chapters_read: 7, is_rereading: false } });
    });
    const site = makeMalSite({ clientId: 'id', clientSecret: 'secret', fetch: f.fetch, pace: fast });
    expect(await site.spot('a1', 2)).toEqual({ entry: { progress: 7, status: 'paused', rereading: false }, of: null });
    expect(f.calls[0].url).toBe('https://api.myanimelist.net/v2/manga/2?fields=num_chapters,my_list_status');
    await site.save('a1', 2, 8, 'planning', false);
    expect(f.calls[1].url).toBe('https://api.myanimelist.net/v2/manga/2/my_list_status');
    const form = new URLSearchParams(String(f.calls[1].init.body));
    expect(form.get('status')).toBe('plan_to_read');
    expect(form.get('num_chapters_read')).toBe('8');
    expect(form.get('is_rereading')).toBe('false');
  });

  it('tells a taken-back login, a missing series and a busy site apart', async () => {
    let status = 401;
    const site = makeMalSite({ clientId: 'id', clientSecret: 'secret', fetch: fakeFetch(() => answer({ error: 'x' }, status)).fetch, pace: fast });
    await expect(site.spot('a1', 2)).rejects.toBeInstanceOf(TokenGone);
    status = 404;
    await expect(site.spot('a1', 2)).rejects.toBeInstanceOf(NoSuchSeries);
    status = 500;
    await expect(site.spot('a1', 2)).rejects.toBeInstanceOf(SiteAway);
    status = 400;
    await expect(site.renew('r1')).rejects.toBeInstanceOf(TokenGone);
    status = 429;
    await expect(site.spot('a1', 2)).rejects.toBeInstanceOf(SiteBusy);
  });
});

describe('MangaBaka as a login sees it', () => {
  const baka = (f: ReturnType<typeof fakeFetch>) => makeMangaBakaSite({ clientId: 'id', clientSecret: 'secret', fetch: f.fetch, pace: fast });

  it('swaps a code with its verifier for a week’s tokens, and renews them', async () => {
    const f = fakeFetch(() => answer({ access_token: 'a1', refresh_token: 'r1', expires_in: 604800, token_type: 'Bearer' }));
    const site = baka(f);
    const tokens = await site.exchange('code', 'https://breader.site/mangabaka', 'v'.repeat(43));
    expect(tokens).toMatchObject({ access: 'a1', refresh: 'r1' });
    expect(Math.abs(tokens.expiresAt!.getTime() - (Date.now() + 604_800_000))).toBeLessThan(5000);
    expect(f.calls[0].url).toBe('https://mangabaka.org/auth/oauth2/token');
    const form = new URLSearchParams(String(f.calls[0].init.body));
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code_verifier')).toBe('v'.repeat(43));
    expect(form.get('redirect_uri')).toBe('https://breader.site/mangabaka');
    expect(form.get('client_secret')).toBe('secret');
    await site.renew('r1');
    const again = new URLSearchParams(String(f.calls[1].init.body));
    expect(again.get('grant_type')).toBe('refresh_token');
    expect(again.get('refresh_token')).toBe('r1');
  });

  it('ends a login with its refresh token, and says when it couldn’t', async () => {
    let status = 200;
    const f = fakeFetch(() => answer({}, status));
    const site = baka(f);
    await site.revoke!('r1');
    expect(f.calls[0].url).toBe('https://mangabaka.org/auth/oauth2/revoke');
    expect(f.calls[0].init.method).toBe('POST');
    const form = new URLSearchParams(String(f.calls[0].init.body));
    expect(form.get('token')).toBe('r1');
    expect(form.get('token_type_hint')).toBe('refresh_token');
    expect(form.get('client_id')).toBe('id');
    expect(form.get('client_secret')).toBe('secret');
    status = 503;
    await expect(site.revoke!('r1')).rejects.toBeInstanceOf(SiteAway);
  });

  it('refuses a code with no verifier without asking, and a refused refresh is a bad login', async () => {
    const f = fakeFetch(() => answer({ error: 'invalid_grant' }, 400));
    const site = baka(f);
    await expect(site.exchange('code', 'https://breader.site/mangabaka')).rejects.toBeInstanceOf(TokenGone);
    expect(f.calls).toEqual([]);
    await expect(site.renew('r1')).rejects.toBeInstanceOf(TokenGone);
  });

  it('reads the list from v2 a page at a time, novels and deleted series left out', async () => {
    const item = (id: number, over: Record<string, unknown> = {}, entry: Record<string, unknown> = {}) => ({
      entry: { state: 'reading', progress_chapter: 3, updated_at: '2026-11-01T10:00:00.000Z', ...entry },
      series: {
        id,
        state: 'active',
        merged_with: null,
        type: 'manga',
        total_chapters: '40',
        titles: [{ title: `Other ${id}`, is_primary: false }, { title: ` Name ${id} `, is_primary: true }],
        source: { anilist: { id: id + 1000 }, my_anime_list: { id: id + 2000 } },
        ...over,
      },
    });
    const pages: Record<string, unknown> = {
      1: { status: 200, pagination: { next: 'https://api.mangabaka.org/v2/my/library?page=2' }, data: [
        item(1),
        item(2, { type: 'novel' }),
        item(3, { state: 'merged', merged_with: 33 }, { state: 'considering', progress_chapter: 7.5 }),
        item(4, { state: 'deleted' }),
        item(5, { titles: [{ title: 'Only' }], source: { anilist: { id: null }, my_anime_list: null }, total_chapters: null }, { state: 'rereading', progress_chapter: null, updated_at: 'never' }),
        item(6, { titles: [] }),
        { entry: null, series: null },
      ] },
      2: { status: 200, pagination: { next: null }, data: [item(7, {}, { state: 'plan_to_read' })] },
    };
    const f = fakeFetch((call) => answer(pages[new URL(call.url).searchParams.get('page') ?? '']));
    const site = baka(f);
    const first = await site.listPage('a1', 1);
    const second = await site.listPage('a1', 2);
    // Oldest added first: a series added while the list is read goes on the last page, never moving the others.
    expect(f.calls.map((c) => c.url)).toEqual([
      'https://api.mangabaka.org/v2/my/library?limit=100&page=1&sort_by=created_at_asc',
      'https://api.mangabaka.org/v2/my/library?limit=100&page=2&sort_by=created_at_asc',
    ]);
    expect((f.calls[0].init.headers as Record<string, string>).authorization).toBe('Bearer a1');
    const at = Date.parse('2026-11-01T10:00:00.000Z');
    expect(first).toEqual({
      next: 2,
      listed: [
        { id: 1, title: 'Name 1', status: 'reading', chapters: 3, of: 40, at, anilist: 1001, mal: 2001 },
        { id: 33, title: 'Name 3', status: 'planning', chapters: 7, of: 40, at, anilist: 1003, mal: 2003 },
        { id: 5, title: 'Only', status: 'reading', chapters: 0, of: null, at: null, anilist: null, mal: null },
      ],
    });
    expect(second).toEqual({ next: null, listed: [{ id: 7, title: 'Name 7', status: 'planning', chapters: 3, of: 40, at, anilist: 1007, mal: 2007 }] });
  });

  it('stops at an empty page, and a list it can’t read is a bad login or MangaBaka away', async () => {
    let status = 200;
    const f = fakeFetch(() => answer({ status, pagination: { next: 'https://api.mangabaka.org/next' }, data: [] }, status));
    const site = baka(f);
    expect(await site.listPage('a1', 1)).toEqual({ listed: [], next: null });
    expect(f.calls).toHaveLength(1);
    status = 401;
    await expect(site.listPage('a1', 1)).rejects.toBeInstanceOf(TokenGone);
    status = 403;
    await expect(site.listPage('a1', 1)).rejects.toBeInstanceOf(TokenGone);
    status = 500;
    await expect(site.listPage('a1', 1)).rejects.toBeInstanceOf(SiteAway);
  });

  it('names the user by their user name, else their nickname, else Anonymous', async () => {
    let data: Record<string, unknown> = { id: 'u1', preferred_username: 'reader', nickname: 'Reader' };
    const f = fakeFetch(() => answer({ status: 200, data }));
    const site = baka(f);
    expect(await site.viewer('a1')).toBe('reader');
    expect(f.calls[0].url).toBe('https://api.mangabaka.org/v1/my/profile');
    expect((f.calls[0].init.headers as Record<string, string>).authorization).toBe('Bearer a1');
    data = { id: 'u1', preferred_username: null, nickname: 'Reader' };
    expect(await site.viewer('a1')).toBe('Reader');
    data = { id: 'u1', preferred_username: null, nickname: null };
    expect(await site.viewer('a1')).toBe('Anonymous');
    data = { preferred_username: null, nickname: null };
    await expect(site.viewer('a1')).rejects.toBeInstanceOf(SiteAway);
  });

  it('reads a series on the list with its chapters, a reread as reading', async () => {
    let entry: Response | null = answer({ status: 200, data: { state: 'rereading', progress_chapter: 12 } });
    const f = fakeFetch((call) => {
      if (call.url.endsWith('/v1/series/9')) return answer({ status: 200, data: { id: 9, total_chapters: '120' } });
      if (entry === null) return answer({ status: 404, message: 'Not Found' }, 404);
      return entry;
    });
    const site = baka(f);
    expect(await site.spot('a1', 9)).toEqual({ entry: { progress: 12, status: 'reading', rereading: true }, of: 120 });
    expect(f.calls.map((c) => c.url)).toEqual(['https://api.mangabaka.org/v1/series/9', 'https://api.mangabaka.org/v1/my/library/9']);
    // The series' own page is asked with no login: one copy cached for every reader.
    expect((f.calls[0].init.headers as Record<string, string>).authorization).toBeUndefined();
    entry = answer({ status: 200, data: { state: 'considering', progress_chapter: null } });
    expect(await site.spot('a1', 9)).toEqual({ entry: { progress: 0, status: 'planning', rereading: false }, of: 120 });
    entry = answer({ status: 200, data: { state: 'paused', progress_chapter: 3 } });
    expect((await site.spot('a1', 9)).entry).toEqual({ progress: 3, status: 'paused', rereading: false });
    entry = null;
    expect(await site.spot('a1', 9)).toEqual({ entry: null, of: 120 });
  });

  it('says a series it doesn’t have is missing', async () => {
    const site = baka(fakeFetch(() => answer({ status: 404, message: 'Not Found' }, 404)));
    await expect(site.spot('a1', 9)).rejects.toBeInstanceOf(NoSuchSeries);
  });

  it('counts only a whole number of chapters', () => {
    expect(bakaChapters('120')).toBe(120);
    expect(bakaChapters(45)).toBe(45);
    expect(bakaChapters(null)).toBeNull();
    expect(bakaChapters('')).toBeNull();
    expect(bakaChapters('0')).toBeNull();
    expect(bakaChapters('12.5')).toBeNull();
    expect(bakaChapters('ongoing')).toBeNull();
  });

  it('changes a series on the list, and adds one not on it yet', async () => {
    let onList = true;
    const f = fakeFetch((call) => {
      if (call.init.method === 'PATCH' && !onList) return answer({ status: 404, message: 'Not Found' }, 404);
      return answer({ status: 200, data: {} }, call.init.method === 'POST' ? 201 : 200);
    });
    const site = baka(f);
    await site.save('a1', 9, 8, 'paused', false);
    expect(f.calls[0].url).toBe('https://api.mangabaka.org/v1/my/library/9');
    expect(f.calls[0].init.method).toBe('PATCH');
    expect(JSON.parse(String(f.calls[0].init.body))).toEqual({ state: 'paused', progress_chapter: 8 });
    onList = false;
    await site.save('a1', 9, 2, 'reading', true);
    expect(f.calls.slice(1).map((c) => c.init.method)).toEqual(['PATCH', 'POST']);
    expect(JSON.parse(String(f.calls[2].init.body))).toEqual({ state: 'rereading', progress_chapter: 2 });
    await site.save('a1', 9, 0, 'planning', false);
    expect(JSON.parse(String(f.calls[4].init.body))).toEqual({ state: 'plan_to_read', progress_chapter: 0 });
  });

  it('says a series it can’t add is missing', async () => {
    const site = baka(fakeFetch(() => answer({ status: 404, message: 'Not Found' }, 404)));
    await expect(site.save('a1', 9, 1, 'reading', false)).rejects.toBeInstanceOf(NoSuchSeries);
  });

  it('counts any 2xx as on the list, an empty answer too, and adds it only after a 404', async () => {
    let reply = () => new Response(null, { status: 204 });
    const f = fakeFetch(() => reply());
    const site = baka(f);
    await site.save('a1', 9, 1, 'reading', false);
    expect(f.calls.map((c) => c.init.method)).toEqual(['PATCH']);
    reply = () => answer({ status: 200, data: true });
    await site.save('a1', 9, 1, 'reading', false);
    expect(f.calls.map((c) => c.init.method)).toEqual(['PATCH', 'PATCH']);
  });

  it('takes a 403 on one series as that series refused, never the login lost', async () => {
    const f = fakeFetch((call) => {
      if (call.url.endsWith('/v1/series/9')) return answer({ status: 200, data: { total_chapters: '5' } });
      return answer({ status: 403, message: 'Forbidden', code: 'series_unavailable' }, 403);
    });
    const site = baka(f);
    await expect(site.spot('a1', 9)).rejects.toBeInstanceOf(SeriesRefused);
    await expect(site.save('a1', 9, 1, 'reading', false)).rejects.toBeInstanceOf(SeriesRefused);
    // Its profile or list refused: the login can't be used.
    await expect(site.viewer('a1')).rejects.toBeInstanceOf(TokenGone);
    const refusedSeries = baka(fakeFetch(() => answer({ status: 403, message: 'Forbidden' }, 403)));
    await expect(refusedSeries.spot('a1', 9)).rejects.toBeInstanceOf(SeriesRefused);
  });

  it('tells a taken-back login, a refused series and a busy site apart', async () => {
    let status = 401;
    let headers: Record<string, string> = {};
    const site = baka(fakeFetch(() => answer({ status, message: 'x' }, status, headers)));
    await expect(site.save('a1', 9, 1, 'reading', false)).rejects.toBeInstanceOf(TokenGone);
    status = 403;
    await expect(site.save('a1', 9, 1, 'reading', false)).rejects.toBeInstanceOf(SeriesRefused);
    status = 500;
    await expect(site.save('a1', 9, 1, 'reading', false)).rejects.toBeInstanceOf(SiteAway);
    status = 429;
    headers = { 'retry-after': '10' };
    await expect(site.save('a1', 9, 1, 'reading', false)).rejects.toBeInstanceOf(SiteBusy);
  });

  it('calls no more while a 429 holds it, up to a minute', async () => {
    const f = fakeFetch(() => answer({ status: 429, message: 'Too Many Requests' }, 429, { 'retry-after': '120' }));
    const site = baka(f);
    await expect(site.save('a1', 9, 1, 'reading', false)).rejects.toBeInstanceOf(SiteAway);
    await expect(site.save('a1', 9, 1, 'reading', false)).rejects.toBeInstanceOf(SiteAway);
    expect(f.calls.length).toBe(1);
  });

  it('finds its series by AniList’s id, else MyAnimeList’s, never a merged one', async () => {
    const f = fakeFetch((call) => {
      if (call.url.endsWith('/v1/source/anilist/1')) return answer({ status: 200, data: { series: [{ id: 50, state: 'active' }] } });
      if (call.url.endsWith('/v1/source/anilist/2')) return answer({ status: 200, data: { series: [{ id: 51, state: 'merged' }] } });
      if (call.url.endsWith('/v1/source/my-anime-list/7')) return answer({ status: 200, data: { series: [{ id: 70, state: 'active' }] } });
      return answer({ status: 404, message: 'Not Found' }, 404);
    });
    const site = baka(f);
    expect(await site.idOf(1, 7)).toBe(50);
    expect(f.calls.length).toBe(1);
    expect((f.calls[0].init.headers as Record<string, string>).authorization).toBeUndefined();
    expect(await site.idOf(2, 7)).toBe(70);
    expect(await site.idOf(3, 7)).toBe(70);
    expect(await site.idOf(3, null)).toBeNull();
    expect(await site.idOf(null, 8)).toBeNull();
    expect(await site.idOf(null, null)).toBeNull();
  });
});

describe('where a login comes back to', () => {
  it('is only the app’s own page for that site', () => {
    const origins = ['https://breader.site', 'http://localhost:5173'];
    expect(returnsHome('https://breader.site/anilist', 'anilist', origins)).toBe(true);
    expect(returnsHome('http://localhost:5173/mal', 'mal', origins)).toBe(true);
    expect(returnsHome('https://breader.site/mal', 'anilist', origins)).toBe(false);
    expect(returnsHome('https://evil.example/anilist', 'anilist', origins)).toBe(false);
    expect(returnsHome('https://breader.site/anilist?x=1', 'anilist', origins)).toBe(false);
    expect(returnsHome('https://breader.site/anilist#x', 'anilist', origins)).toBe(false);
    expect(returnsHome('not a url', 'anilist', origins)).toBe(false);
    expect(returnsHome('https://evil@breader.site/anilist', 'anilist', origins)).toBe(false);
    expect(returnsHome('https://a:b@breader.site/anilist', 'anilist', origins)).toBe(false);
    expect(returnsHome('https://:b@breader.site/anilist', 'anilist', origins)).toBe(false);
  });
});

/** A list site of our own: each user's list by their token, what was asked, and how it fails when told to. */
function fakeSite(tracker: SyncTracker) {
  const lists = new Map<string, Map<number, Entry>>();
  const saved: { access: string; id: number; progress: number; status: ListStatus; rereading: boolean }[] = [];
  const spots: { access: string; id: number }[] = [];
  const fail = { exchange: null as Error | null, spot: null as Error | null };
  const chapters = new Map<number, number>();
  let renewed = 0;
  const site: Site & { lists: typeof lists; saved: typeof saved; spots: typeof spots; fail: typeof fail; chapters: typeof chapters; renewed: () => number } = {
    tracker,
    clientId: `${tracker}-client`,
    lists,
    saved,
    spots,
    fail,
    chapters,
    renewed: () => renewed,
    async exchange(code): Promise<Tokens> {
      if (fail.exchange) throw fail.exchange;
      let expiresAt: Date | null = null;
      let refresh: string | null = null;
      if (tracker !== 'anilist') {
        expiresAt = new Date(Date.now() + 3_600_000);
        refresh = `refresh-${code}`;
      }
      return { access: `access-${code}`, refresh, expiresAt };
    },
    async renew(refresh) {
      renewed += 1;
      return { access: refresh.replace('refresh-', 'access-'), refresh, expiresAt: new Date(Date.now() + 3_600_000) };
    },
    async viewer(access) {
      return access.replace('access-', 'user-');
    },
    async spot(access, id) {
      spots.push({ access, id });
      if (fail.spot) throw fail.spot;
      return { entry: lists.get(access)?.get(id) ?? null, of: chapters.get(id) ?? null };
    },
    async save(access, id, progress, status, rereading) {
      saved.push({ access, id, progress, status, rereading });
      let list = lists.get(access);
      if (!list) {
        list = new Map();
        lists.set(access, list);
      }
      list.set(id, { progress, status, rereading });
    },
  };
  return site;
}

/** MangaBaka of our own: fakeSite, and its ids by AniList's or MyAnimeList's. */
function fakeBaka() {
  const site = fakeSite('mangabaka');
  const ids = new Map<string, number>();
  const looked: Array<[number | null, number | null]> = [];
  const revoked: string[] = [];
  const refuse = { revoke: false, look: false };
  // per: series a page of the list holds; read: each page asked, by the token it was asked with.
  const shelf = { listed: [] as BakaListed[], per: 100, read: [] as Array<[string, number]>, fail: null as Error | null };
  type Extra = { ids: typeof ids; looked: typeof looked; revoked: typeof revoked; refuse: typeof refuse; shelf: typeof shelf };
  const baka: typeof site & MangaBakaSite & Extra = Object.assign(site, {
    ids,
    looked,
    revoked,
    refuse,
    shelf,
    async listPage(access: string, page: number) {
      shelf.read.push([access, page]);
      if (shelf.fail) throw shelf.fail;
      const listed = shelf.listed.slice((page - 1) * shelf.per, page * shelf.per);
      let next: number | null = null;
      if (page * shelf.per < shelf.listed.length) next = page + 1;
      return { listed, next };
    },
    async revoke(refresh: string) {
      revoked.push(refresh);
      if (refuse.revoke) throw new SiteAway('mangabaka', 'down');
    },
    async idOf(anilist: number | null, mal: number | null) {
      looked.push([anilist, mal]);
      if (refuse.look) throw new SiteAway('mangabaka', 'down');
      return ids.get(`a${anilist}`) ?? ids.get(`m${mal}`) ?? null;
    },
  });
  return baka;
}

type Reader = ReturnType<typeof browser>;

/** A reader with a library, its manga app and its sites. */
async function reader() {
  const anilist = fakeSite('anilist');
  const mal = fakeSite('mal');
  const mangabaka = fakeBaka();
  const app = makeApp({ ...deps, trackerSites: { anilist, mal, mangabaka } });
  const b = browser(undefined, app);
  const libraryId = randomUUID();
  const { newLibraryKey } = await import('@breader/shared');
  const r = await b.post('/v1/libraries', { libraryId, key: newLibraryKey() });
  expect(r.status).toBe(201);
  return { b, libraryId, anilist, mal, mangabaka };
}

const redirect = (tracker: SyncTracker) => `${env.ALLOWED_ORIGINS[0]}/${tracker}`;
const series = (over = {}) => book({ source: 'remote', format: 'CBZ', url: `mangadex:${randomUUID()}:en`, words: 0, line: '', adult: false, ...over });

async function connect(b: Reader, tracker: SyncTracker, code: string) {
  let verifier: string | undefined;
  if (tracker !== 'anilist') verifier = 'v'.repeat(64);
  return b.post(`/v1/trackers/${tracker}/connect`, { code, redirect: redirect(tracker), verifier });
}

describe('connecting a list', () => {
  it('needs a library', async () => {
    const r = await browser().get('/v1/trackers');
    expect(r.status).toBe(401);
  });

  it('says which sites this server connects to, and none connected yet', async () => {
    const { b } = await reader();
    const r = await b.get('/v1/trackers');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ links: [], clients: { anilist: 'anilist-client', mal: 'mal-client', mangabaka: 'mangabaka-client' }, asked: false, requested: [] });
    const none = browser(undefined, makeApp({ ...deps, trackerSites: {} }));
    const libraryId = randomUUID();
    const { newLibraryKey } = await import('@breader/shared');
    await none.post('/v1/libraries', { libraryId, key: newLibraryKey() });
    expect((await none.get('/v1/trackers')).body.clients).toEqual({ anilist: null, mal: null, mangabaka: null });
    expect((await connect(none, 'anilist', 'c')).status).toBe(404);
  });

  it('counts each look at the trackers once against the limit', async () => {
    const { b } = await reader();
    for (let i = 0; i < 300; i += 1) expect((await b.get('/v1/trackers')).status).toBe(200);
    expect((await b.get('/v1/trackers')).status).toBe(429);
  });

  it('keeps the login sealed and shows the user name', async () => {
    const { b, libraryId } = await reader();
    const code = randomUUID();
    const r = await connect(b, 'anilist', code);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ tracker: 'anilist', user: `user-${code}`, broken: false });
    expect((await b.get('/v1/trackers')).body.links).toEqual([{ tracker: 'anilist', user: `user-${code}`, broken: false }]);
    const { rows } = await primary.pool.query('SELECT access_sealed FROM tracker_links WHERE library_id = $1', [libraryId]);
    expect(rows[0].access_sealed).not.toContain(code);
  });

  it('refuses a login sent back anywhere but the app, an unknown site, and odd bodies', async () => {
    const { b } = await reader();
    expect((await b.post('/v1/trackers/anilist/connect', { code: 'c', redirect: 'https://evil.example/anilist' })).status).toBe(400);
    expect((await b.post('/v1/trackers/kitsu/connect', { code: 'c', redirect: redirect('anilist') })).status).toBe(400);
    expect((await b.post('/v1/trackers/anilist/connect', { code: '', redirect: redirect('anilist') })).status).toBe(400);
    expect((await b.post('/v1/trackers/anilist/connect', { code: 'x'.repeat(5000), redirect: redirect('anilist') })).status).toBe(400);
    expect((await b.post('/v1/trackers/mal/connect', { code: 'c', redirect: redirect('mal'), verifier: 'short' })).status).toBe(400);
    expect((await b.get('/v1/trackers')).body.links).toEqual([]);
  });

  it('tells a refused login from a site that’s away', async () => {
    const { b, anilist } = await reader();
    anilist.fail.exchange = new TokenGone('anilist');
    const refused = await connect(b, 'anilist', 'c');
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('tracker_login');
    anilist.fail.exchange = new SiteAway('anilist', 'down');
    const away = await connect(b, 'anilist', 'c');
    expect(away.status).toBe(503);
    expect(away.body.code).toBe('tracker_away');
  });

  it('connects both at once, again after a break, and disconnects one', async () => {
    const { b, libraryId } = await reader();
    await connect(b, 'anilist', 'one');
    await connect(b, 'mal', 'two');
    await primary.pool.query('UPDATE tracker_links SET broken_at = now() WHERE library_id = $1 AND tracker = $2', [libraryId, 'mal']);
    expect((await b.get('/v1/trackers')).body.links).toContainEqual({ tracker: 'mal', user: 'user-two', broken: true });
    await connect(b, 'mal', 'three');
    expect((await b.get('/v1/trackers')).body.links).toContainEqual({ tracker: 'mal', user: 'user-three', broken: false });
    expect((await b.del('/v1/trackers/anilist')).status).toBe(200);
    expect((await b.get('/v1/trackers')).body.links).toEqual([{ tracker: 'mal', user: 'user-three', broken: false }]);
  });

  it('ends a MangaBaka login on MangaBaka as it disconnects, and forgets it even when MangaBaka is away', async () => {
    const { b, mangabaka } = await reader();
    await connect(b, 'mangabaka', 'one');
    expect((await b.del('/v1/trackers/mangabaka')).status).toBe(200);
    await vi.waitFor(() => expect(mangabaka.revoked).toEqual(['refresh-one']));
    expect((await b.get('/v1/trackers')).body.links).toEqual([]);
    mangabaka.refuse.revoke = true;
    await connect(b, 'mangabaka', 'two');
    expect((await b.del('/v1/trackers/mangabaka')).status).toBe(200);
    await vi.waitFor(() => expect(mangabaka.revoked).toEqual(['refresh-one', 'refresh-two']));
    expect((await b.get('/v1/trackers')).body.links).toEqual([]);
    // Not connected: nothing to end.
    expect((await b.del('/v1/trackers/mangabaka')).status).toBe(200);
    expect(mangabaka.revoked).toHaveLength(2);
  });
});

const aniCard = (id: number): AniCard => ({ id, title: `Card ${id}`, names: [], cover: true, kind: 'manga', format: 'Manga', status: 'ongoing', year: 2020, adult: false });

/** AniList's cards for a few ids, by AniList's and by MyAnimeList's, and what was asked. */
function fakeCards(byId: number[], byMal: Record<number, number>) {
  const asked = { ids: [] as number[][], mal: [] as number[][] };
  return {
    asked,
    async byIds(ids: number[]) {
      asked.ids.push(ids);
      const out: Record<string, AniCard> = {};
      for (const id of ids) if (byId.includes(id)) out[id] = aniCard(id);
      return out;
    },
    async byMal(ids: number[]) {
      asked.mal.push(ids);
      const out: Record<string, AniCard> = {};
      for (const id of ids) if (byMal[id]) out[id] = aniCard(byMal[id]);
      return out;
    },
  };
}

const listed = (id: number, anilist: number | null, mal: number | null): BakaListed =>
  ({ id, title: `Baka ${id}`, status: 'reading', chapters: 2, of: 10, at: 5, anilist, mal });

describe('a MangaBaka list for Import list', () => {
  it('finds each series’ card by its AniList id, else its MyAnimeList id, and leaves one with neither without', async () => {
    const cards = fakeCards([11, 12], { 23: 99, 24: 98 });
    const entries = await bakaEntries([listed(1, 11, 21), listed(2, 12, null), listed(3, 13, 23), listed(4, null, 24), listed(5, null, null), listed(6, 11, null)], cards);
    expect(entries.map((e) => [e.id, e.card?.id ?? null])).toEqual([[1, 11], [2, 12], [3, 99], [4, 98], [5, null], [6, 11]]);
    expect(entries[0]).toEqual({ id: 1, title: 'Baka 1', status: 'reading', chapters: 2, of: 10, at: 5, card: aniCard(11) });
    // Each id once; only those AniList didn't know by its own id go by MyAnimeList's.
    expect(cards.asked.ids).toEqual([[11, 12, 13]]);
    expect(cards.asked.mal).toEqual([[23, 24]]);
  });

  it('asks AniList a page of ids at a time, and nothing for an empty list', async () => {
    const many = Array.from({ length: 120 }, (_, i) => listed(i + 1, i + 1, null));
    const cards = fakeCards([], {});
    await bakaEntries(many, cards);
    expect(cards.asked.ids.map((ids) => ids.length)).toEqual([50, 50, 20]);
    expect(cards.asked.mal.map((ids) => ids.length)).toEqual([]);
    const none = fakeCards([], {});
    expect(await bakaEntries([], none)).toEqual([]);
    expect(none.asked).toEqual({ ids: [], mal: [] });
  });

  const bakaApp = (mangabaka: ReturnType<typeof fakeBaka>, manga: unknown = { anilist: fakeCards([11], {}) }) =>
    makeApp({ ...deps, manga: manga as never, trackerSites: { mangabaka } });

  async function bakaReader(manga: unknown = { anilist: fakeCards([11], {}) }) {
    const mangabaka = fakeBaka();
    const b = browser(undefined, bakaApp(mangabaka, manga));
    const libraryId = randomUUID();
    const { newLibraryKey } = await import('@breader/shared');
    await b.post('/v1/libraries', { libraryId, key: newLibraryKey() });
    return { b, libraryId, mangabaka };
  }

  it('reads the linked account’s list, never kept along the way', async () => {
    const { b, mangabaka } = await bakaReader();
    mangabaka.shelf.listed = [listed(1, 11, null), listed(2, null, null)];
    await connect(b, 'mangabaka', 'one');
    const r = await b.get('/v1/trackers/mangabaka/list');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(r.body.entries.map((e: { id: number; card: AniCard | null }) => [e.id, e.card?.id ?? null])).toEqual([[1, 11], [2, null]]);
    expect(mangabaka.shelf.read).toEqual([['access-one', 1]]);
  });

  it('gives the list a page at a time, with the next page’s number', async () => {
    const { b, mangabaka } = await bakaReader();
    mangabaka.shelf.listed = [listed(1, 11, null), listed(2, null, null), listed(3, null, null)];
    mangabaka.shelf.per = 2;
    await connect(b, 'mangabaka', 'one');
    const first = await b.get('/v1/trackers/mangabaka/list?page=1');
    expect(first.status).toBe(200);
    expect(first.body.entries.map((e: { id: number }) => e.id)).toEqual([1, 2]);
    expect(first.body.next).toBe(2);
    const last = await b.get('/v1/trackers/mangabaka/list?page=2');
    expect(last.body.entries.map((e: { id: number }) => e.id)).toEqual([3]);
    expect(last.body.next).toBeNull();
    expect(mangabaka.shelf.read).toEqual([['access-one', 1], ['access-one', 2]]);
    for (const page of ['0', '-1', '1.5', 'x', '10001', '']) {
      expect((await b.get(`/v1/trackers/mangabaka/list?page=${page}`)).status).toBe(400);
    }
  });

  it('reads an older app the whole list, and stops once it stops waiting', async () => {
    const { b, mangabaka } = await bakaReader();
    mangabaka.shelf.listed = Array.from({ length: 5 }, (_, i) => listed(i + 1, null, null));
    mangabaka.shelf.per = 1;
    await connect(b, 'mangabaka', 'one');
    const whole = await b.get('/v1/trackers/mangabaka/list');
    expect(whole.body.entries.map((e: { id: number }) => e.id)).toEqual([1, 2, 3, 4, 5]);
    expect(whole.body.next).toBeNull();
    // Gone after its second page: no more are read for it.
    mangabaka.shelf.read.length = 0;
    const leaving = new AbortController();
    const listPage = mangabaka.listPage;
    mangabaka.listPage = async (access, page) => {
      if (page === 2) leaving.abort();
      return listPage(access, page);
    };
    const left = await bakaApp(mangabaka).request('/v1/trackers/mangabaka/list', { headers: { cookie: b.cookie, origin: env.ALLOWED_ORIGINS[0] }, signal: leaving.signal });
    expect(left.status).toBe(503);
    expect(mangabaka.shelf.read.map(([, page]) => page)).toEqual([1, 2]);
  });

  it('needs a library and a working MangaBaka link', async () => {
    expect((await browser().get('/v1/trackers/mangabaka/list')).status).toBe(401);
    const { b, libraryId } = await bakaReader();
    const none = await b.get('/v1/trackers/mangabaka/list');
    expect(none.status).toBe(409);
    expect(none.body.code).toBe('tracker_unlinked');
    await connect(b, 'mangabaka', 'one');
    await primary.pool.query('UPDATE tracker_links SET broken_at = now() WHERE library_id = $1', [libraryId]);
    expect((await b.get('/v1/trackers/mangabaka/list')).body.code).toBe('tracker_unlinked');
  });

  it('marks a login MangaBaka took back as broken, and tells MangaBaka being away apart', async () => {
    const { b, mangabaka } = await bakaReader();
    await connect(b, 'mangabaka', 'one');
    mangabaka.shelf.fail = new SiteAway('mangabaka', 'down');
    const away = await b.get('/v1/trackers/mangabaka/list');
    expect(away.status).toBe(503);
    expect(away.body.code).toBe('tracker_away');
    expect((await b.get('/v1/trackers')).body.links).toEqual([{ tracker: 'mangabaka', user: 'user-one', broken: false }]);
    mangabaka.shelf.fail = new TokenGone('mangabaka');
    const gone = await b.get('/v1/trackers/mangabaka/list');
    expect(gone.status).toBe(409);
    expect(gone.body.code).toBe('tracker_unlinked');
    expect((await b.get('/v1/trackers')).body.links).toEqual([{ tracker: 'mangabaka', user: 'user-one', broken: true }]);
  });

  it('says so where the server has no MangaBaka or no manga', async () => {
    const off = browser(undefined, makeApp({ ...deps, trackerSites: {} }));
    const { newLibraryKey } = await import('@breader/shared');
    await off.post('/v1/libraries', { libraryId: randomUUID(), key: newLibraryKey() });
    expect((await off.get('/v1/trackers/mangabaka/list')).status).toBe(404);
    const { b } = await bakaReader(null);
    const r = await b.get('/v1/trackers/mangabaka/list');
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('manga_off');
  });
});

describe('series an import found', () => {
  it('keeps their ids, and those found by name alone wait for the reader', async () => {
    const { b } = await reader();
    const save = await b.post('/v1/trackers/series', {
      series: [
        { bookId: 'b-sure', anilist: 1, mal: 2, sure: true, listed: 'Sure' },
        { bookId: 'b-unsure', anilist: 3, mal: null, sure: false, listed: 'Maybe' },
      ],
    });
    expect(save.status).toBe(200);
    expect((await b.get('/v1/trackers/unsure')).body).toEqual({ series: [{ bookId: 'b-unsure', listed: 'Maybe' }] });
    await b.post('/v1/trackers/checked', { bookId: 'b-unsure', keep: true });
    expect((await b.get('/v1/trackers/unsure')).body.series).toEqual([]);
  });

  it('forgets one the reader discarded, and only in their library', async () => {
    const one = await reader();
    const two = await reader();
    await one.b.post('/v1/trackers/series', { series: [{ bookId: 'b1', anilist: 3, mal: null, sure: false, listed: 'Maybe' }] });
    await two.b.post('/v1/trackers/series', { series: [{ bookId: 'b1', anilist: 3, mal: null, sure: false, listed: 'Maybe' }] });
    await one.b.post('/v1/trackers/checked', { bookId: 'b1', keep: false });
    expect((await one.b.get('/v1/trackers/unsure')).body.series).toEqual([]);
    expect((await two.b.get('/v1/trackers/unsure')).body.series).toEqual([{ bookId: 'b1', listed: 'Maybe' }]);
  });

  it('gives one picked in its place its ids, sure', async () => {
    const { b, libraryId } = await reader();
    await b.post('/v1/trackers/series', {
      series: [
        { bookId: 'wrong', anilist: 3, mal: 30, sure: false, listed: 'Maybe' },
        { bookId: 'right', anilist: 9, mal: null, sure: true, listed: 'Other' },
      ],
    });
    expect((await b.post('/v1/trackers/checked', { bookId: 'wrong', keep: false, to: 'right' })).status).toBe(200);
    const { rows } = await primary.pool.query('SELECT book_id, anilist_id, mal_id, sure FROM tracker_series WHERE library_id = $1', [libraryId]);
    expect(rows).toEqual([{ book_id: 'right', anilist_id: 3, mal_id: 30, sure: true }]);
    expect((await b.get('/v1/trackers/unsure')).body.series).toEqual([]);
  });

  it('keeps a series named twice in one lot once, as last named', async () => {
    const { b, libraryId } = await reader();
    const save = await b.post('/v1/trackers/series', {
      series: [
        { bookId: 'twice', anilist: 1, mal: null, sure: false, listed: 'First' },
        { bookId: 'twice', anilist: 2, mal: 20, sure: true, listed: 'Last' },
      ],
    });
    expect(save.status).toBe(200);
    const { rows } = await primary.pool.query('SELECT anilist_id, mal_id, sure, listed FROM tracker_series WHERE library_id = $1', [libraryId]);
    expect(rows).toEqual([{ anilist_id: 2, mal_id: 20, sure: true, listed: 'Last' }]);
  });

  it('come in the sync’s push with their books, and a check does too', async () => {
    const { b, libraryId } = await reader();
    const sure = series();
    const maybe = series();
    const other = series();
    const r = await b.post('/v1/sync/push', push(libraryId,
      { type: 'book.put', book: sure },
      { type: 'book.put', book: maybe },
      { type: 'book.put', book: other },
      { type: 'tracker.put', series: [
        { bookId: sure.id, anilist: 1, mal: 2, sure: true, listed: 'Sure' },
        { bookId: maybe.id, anilist: 3, mal: 30, sure: false, listed: 'Maybe' },
        { bookId: other.id, anilist: 4, mal: null, sure: false, listed: 'Other' },
      ] },
    ));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const unsure = async () => (await b.get('/v1/trackers/unsure')).body.series.map((x: { listed: string }) => x.listed).sort();
    expect(await unsure()).toEqual(['Maybe', 'Other']);
    await b.post('/v1/sync/push', push(libraryId, { type: 'tracker.checked', bookId: other.id, keep: true }));
    expect(await unsure()).toEqual(['Maybe']);
    // Picked another in its place: it takes the ids, sure, and the wrong one goes.
    const right = series();
    await b.post('/v1/sync/push', push(libraryId, { type: 'book.put', book: right }, { type: 'tracker.checked', bookId: maybe.id, keep: false, to: right.id }, { type: 'book.remove', bookId: maybe.id }));
    const { rows } = await primary.pool.query('SELECT book_id, anilist_id, mal_id, sure FROM tracker_series WHERE library_id = $1 AND anilist_id = 3', [libraryId]);
    expect(rows).toEqual([{ book_id: right.id, anilist_id: 3, mal_id: 30, sure: true }]);
    expect(await unsure()).toEqual([]);
  });

  it('keeps a discarded one behind its removal, so Undo brings it back unsure', async () => {
    const { b, libraryId } = await reader();
    const maybe = series();
    await b.post('/v1/sync/push', push(libraryId, { type: 'book.put', book: maybe }, { type: 'tracker.put', series: [{ bookId: maybe.id, anilist: 3, mal: 30, sure: false, listed: 'Maybe' }] }));
    await b.post('/v1/sync/push', push(libraryId, { type: 'tracker.checked', bookId: maybe.id, keep: false }, { type: 'book.remove', bookId: maybe.id }));
    expect((await b.get('/v1/trackers/unsure')).body.series).toEqual([]);
    await b.post('/v1/sync/push', push(libraryId, { type: 'book.restore', bookId: maybe.id }));
    expect((await b.get('/v1/trackers/unsure')).body.series).toEqual([{ bookId: maybe.id, listed: 'Maybe' }]);
    const { rows } = await primary.pool.query('SELECT anilist_id, mal_id, sure FROM tracker_series WHERE library_id = $1', [libraryId]);
    expect(rows).toEqual([{ anilist_id: 3, mal_id: 30, sure: false }]);
    // Taken out of Personal, it isn't asked about.
    await primary.pool.query('UPDATE library_items SET shared_only = true WHERE library_id = $1', [libraryId]);
    expect((await b.get('/v1/trackers/unsure')).body.series).toEqual([]);
  });

  it('refuses an odd series or check in the push', async () => {
    const { b, libraryId } = await reader();
    const r = await b.post('/v1/sync/push', push(libraryId,
      { type: 'tracker.put', series: [] },
      { type: 'tracker.put', series: [{ bookId: 'b', anilist: 0, mal: null, sure: true, listed: '' }] },
      { type: 'tracker.checked', bookId: 'has space', keep: true },
    ));
    expect(r.body.rejected.map((x: { code: string }) => x.code)).toEqual(['bad_change', 'bad_change', 'bad_change']);
    expect((await primary.pool.query('SELECT 1 FROM tracker_series WHERE library_id = $1', [libraryId])).rowCount).toBe(0);
  });

  it('refuses an empty or odd list', async () => {
    const { b } = await reader();
    expect((await b.post('/v1/trackers/series', { series: [] })).status).toBe(400);
    expect((await b.post('/v1/trackers/series', { series: [{ bookId: 'b', anilist: -1, mal: null, sure: true, listed: '' }] })).status).toBe(400);
    expect((await b.post('/v1/trackers/series', { series: [{ bookId: 'b', anilist: 2 ** 31, mal: null, sure: true, listed: '' }] })).status).toBe(400);
    expect((await b.post('/v1/trackers/checked', { bookId: '', keep: true })).status).toBe(400);
  });
});

/**
 * Runs the sync once over every library with these sites, finding no ids unless given hands. `rests`
 * is what the runs before remember of lookups that failed; nothing unless given.
 */
async function run(sites: { anilist: Site; mal: Site; mangabaka?: MangaBakaSite }, ids: IdHands | null = null, now = Date.now(), rests = new Rests()) {
  const result = await runTrackers({ pool: primary.pool, pepper: env.KEY_PEPPER, sites, ids, rests, now: () => now }, new AbortController().signal);
  expect(result).not.toBeNull();
  return result!;
}

const prefs = (trackers: Record<string, boolean>) => ({ type: 'settings.put', prefs: { trackers } });
/** Read on to chapter `chapter`: the mark only moves forward, by how far into the series it is. */
const readTo = (bookId: string, chapter: number, progress = chapter / 100) => ({
  type: 'read.put',
  bookId,
  read: { progress, line: '', lastOpened: Date.now(), mark: at(chapter, progress) },
});

/** A reader with a series in My manga read to chapter `chapter`, its ids kept, AniList connected. */
async function syncing(trackers: Record<string, boolean>, chapter = 6) {
  const r = await reader();
  const s = series();
  const code = randomUUID();
  await connect(r.b, 'anilist', code);
  const anilistId = Math.floor(Math.random() * 1e8);
  await r.b.post('/v1/sync/push', push(r.libraryId, { type: 'book.put', book: s }, prefs(trackers), readTo(s.id, chapter)));
  await r.b.post('/v1/trackers/series', { series: [{ bookId: s.id, anilist: anilistId, mal: anilistId + 1, sure: true, listed: s.title }] });
  return { ...r, s, access: `access-${code}`, anilistId };
}

describe('keeping the lists where the reader is', () => {
  it('sends each chapter read, once, to every list connected', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    await connect(r.b, 'mal', `m${r.anilistId}`);
    await run(r);
    expect(r.anilist.saved.filter((x) => x.access === r.access)).toEqual([{ access: r.access, id: r.anilistId, progress: 5, status: 'reading', rereading: false }]);
    expect(r.mal.saved.filter((x) => x.id === r.anilistId + 1)).toEqual([{ access: `access-m${r.anilistId}`, id: r.anilistId + 1, progress: 5, status: 'reading', rereading: false }]);
    // Nothing new read: the list isn't asked again.
    const asked = r.anilist.spots.length;
    await run(r);
    expect(r.anilist.spots.filter((x) => x.access === r.access).length).toBe(1);
    expect(r.anilist.spots.length).toBeGreaterThanOrEqual(asked);
    // The next chapter goes at the next run.
    await r.b.post('/v1/sync/push', push(r.libraryId, readTo(r.s.id, 7)));
    await run(r);
    expect(r.anilist.saved.filter((x) => x.access === r.access).map((x) => x.progress)).toEqual([5, 6]);
  });

  it('sends every series again to a list connected anew, but not to the same one after a break', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    await run(r);
    const sentTo = (access: string) => r.anilist.saved.filter((x) => x.access === access).map((x) => x.progress);
    expect(sentTo(r.access)).toEqual([5]);
    // The same account, connected again after the site took the login back: nothing new to send.
    await primary.pool.query('UPDATE tracker_links SET broken_at = now() WHERE library_id = $1', [r.libraryId]);
    await connect(r.b, 'anilist', r.access.slice('access-'.length));
    await run(r);
    expect(r.anilist.spots.filter((x) => x.access === r.access).length).toBe(1);
    // Disconnected, then another account: it gets the series too.
    await r.b.del('/v1/trackers/anilist');
    const other = randomUUID();
    await connect(r.b, 'anilist', other);
    await run(r);
    expect(sentTo(`access-${other}`)).toEqual([5]);
  });

  it('sends nothing while Sync is off, and only on Sync now while Auto Sync is', async () => {
    const off = await syncing({ sync: false, auto: true, all: true });
    await run(off);
    expect(off.anilist.spots.filter((x) => x.access === off.access)).toEqual([]);

    const manual = await syncing({ sync: true, auto: false, all: true });
    await run(manual);
    expect(manual.anilist.saved.filter((x) => x.access === manual.access)).toEqual([]);
    expect((await manual.b.post('/v1/trackers/sync-now')).status).toBe(200);
    expect((await manual.b.get('/v1/trackers')).body.asked).toBe(true);
    await run(manual);
    expect(manual.anilist.saved.filter((x) => x.access === manual.access).map((x) => x.progress)).toEqual([5]);
    // Done: the next run waits for another Sync now.
    const { rows } = await primary.pool.query('SELECT asked_at FROM tracker_links WHERE library_id = $1', [manual.libraryId]);
    expect(rows[0].asked_at).toBeNull();
    expect((await manual.b.get('/v1/trackers')).body.asked).toBe(false);
    await manual.b.post('/v1/sync/push', push(manual.libraryId, readTo(manual.s.id, 9)));
    await run(manual);
    expect(manual.anilist.saved.filter((x) => x.access === manual.access).map((x) => x.progress)).toEqual([5]);
  });

  it('adds a series missing from the list only with Sync all', async () => {
    const only = await syncing({ sync: true, auto: true, all: false });
    await run(only);
    expect(only.anilist.spots.filter((x) => x.access === only.access).length).toBe(1);
    expect(only.anilist.saved.filter((x) => x.access === only.access)).toEqual([]);
    // On the list already: moved on.
    const onList = await syncing({ sync: true, auto: true, all: false });
    onList.anilist.lists.set(onList.access, new Map([[onList.anilistId, { progress: 2, status: 'reading', rereading: false }]]));
    await run(onList);
    expect(onList.anilist.saved.filter((x) => x.access === onList.access).map((x) => x.progress)).toEqual([5]);
  });

  it('leaves 18+ series out unless Sync 18+ is on', async () => {
    const r = await syncing({ sync: true, auto: true, all: true, adult: false });
    await r.b.post('/v1/sync/push', push(r.libraryId, { type: 'edit.put', bookId: r.s.id, edit: { adult: true } }));
    await run(r);
    expect(r.anilist.spots.filter((x) => x.access === r.access)).toEqual([]);
    await r.b.post('/v1/sync/push', push(r.libraryId, prefs({ sync: true, auto: true, all: true, adult: true })));
    await run(r);
    expect(r.anilist.saved.filter((x) => x.access === r.access).length).toBe(1);
  });

  it('leaves a series out that the reader keeps off their trackers, and sends it once they let it', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    await r.b.post('/v1/sync/push', push(r.libraryId, { type: 'edit.put', bookId: r.s.id, edit: { track: false } }));
    await run(r);
    expect(r.anilist.spots.filter((x) => x.access === r.access)).toEqual([]);
    await r.b.post('/v1/sync/push', push(r.libraryId, { type: 'edit.put', bookId: r.s.id, edit: { track: null } }));
    await run(r);
    expect(r.anilist.saved.filter((x) => x.access === r.access).map((x) => x.progress)).toEqual([5]);
  });

  it('never sends a series found by name alone until the reader keeps it', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    await r.b.post('/v1/trackers/series', { series: [{ bookId: r.s.id, anilist: r.anilistId, mal: null, sure: false, listed: 'Maybe' }] });
    await run(r);
    expect(r.anilist.spots.filter((x) => x.access === r.access)).toEqual([]);
    await r.b.post('/v1/trackers/checked', { bookId: r.s.id, keep: true });
    await run(r);
    expect(r.anilist.saved.filter((x) => x.access === r.access).length).toBe(1);
  });

  it('marks a login the site no longer takes, and sends nothing more to it', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    r.anilist.fail.spot = new TokenGone('anilist');
    await run(r);
    expect((await r.b.get('/v1/trackers')).body.links).toEqual([{ tracker: 'anilist', user: r.access.replace('access-', 'user-'), broken: true }]);
    r.anilist.fail.spot = null;
    await run(r);
    expect(r.anilist.spots.filter((x) => x.access === r.access).length).toBe(1);
  });

  it('tries a busy site again at the next run', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    r.anilist.fail.spot = new SiteAway('anilist', 'busy');
    const first = await run(r);
    expect(first.more).toBe(true);
    r.anilist.fail.spot = null;
    await run(r);
    expect(r.anilist.saved.filter((x) => x.access === r.access).length).toBe(1);
  });

  it('finds the ids of a series no import named, and the MyAnimeList id of one that named only AniList’s', async () => {
    const r = await reader();
    await connect(r.b, 'mal', `m-${r.libraryId}`);
    const named = series();
    const imported = series();
    const malOf = Math.floor(Math.random() * 1e8);
    await r.b.post(
      '/v1/sync/push',
      push(r.libraryId, { type: 'book.put', book: named }, { type: 'book.put', book: imported }, prefs({ sync: true, auto: true, all: true }), readTo(named.id, 3), readTo(imported.id, 4)),
    );
    await r.b.post('/v1/trackers/series', { series: [{ bookId: imported.id, anilist: malOf, mal: null, sure: true, listed: imported.title }] });
    const hands: IdHands = {
      async mangadexLinks() {
        return [{ site: 'mal', url: `https://myanimelist.net/manga/${malOf + 7}` }] as never;
      },
      async findByName() {
        return null;
      },
      async malIdOf(id) {
        return id + 1;
      },
    };
    // Other tests' libraries may take the run's finds first: a few runs settle them all.
    for (let i = 0; i < 20; i += 1) await run(r, hands);
    const { rows } = await primary.pool.query('SELECT book_id, anilist_id, mal_id FROM tracker_series WHERE library_id = $1 ORDER BY book_id', [r.libraryId]);
    expect(rows).toContainEqual({ book_id: named.id, anilist_id: null, mal_id: malOf + 7 });
    expect(rows).toContainEqual({ book_id: imported.id, anilist_id: malOf, mal_id: malOf + 1 });
    const sent = r.mal.saved.filter((x) => x.access === `access-m-${r.libraryId}`).map((x) => [x.id, x.progress]);
    expect(sent).toContainEqual([malOf + 7, 2]);
    expect(sent).toContainEqual([malOf + 1, 3]);
  });

  it('leaves out a series not known yet to be 18+ or not, until Sync 18+ is on', async () => {
    const r = await reader();
    const code = randomUUID();
    await connect(r.b, 'anilist', code);
    const s = series({ adult: undefined });
    const anilistId = Math.floor(Math.random() * 1e8);
    await r.b.post('/v1/sync/push', push(r.libraryId, { type: 'book.put', book: s }, prefs({ sync: true, auto: true, all: true }), readTo(s.id, 4)));
    await r.b.post('/v1/trackers/series', { series: [{ bookId: s.id, anilist: anilistId, mal: null, sure: true, listed: s.title }] });
    await run(r);
    expect(r.anilist.spots.filter((x) => x.access === `access-${code}`)).toEqual([]);
    await r.b.post('/v1/sync/push', push(r.libraryId, prefs({ sync: true, auto: true, all: true, adult: true })));
    await run(r);
    expect(r.anilist.saved.filter((x) => x.access === `access-${code}`).map((x) => x.progress)).toEqual([3]);
  });

  it('leaves out a series taken out of Personal, and a library moved into an account', async () => {
    const shared = await syncing({ sync: true, auto: true, all: true });
    await primary.pool.query('UPDATE library_items SET shared_only = true WHERE library_id = $1', [shared.libraryId]);
    await run(shared);
    expect(shared.anilist.spots.filter((x) => x.access === shared.access)).toEqual([]);

    const retired = await syncing({ sync: true, auto: true, all: true });
    await primary.pool.query('UPDATE libraries SET retired_at = now() WHERE id = $1', [retired.libraryId]);
    await run(retired);
    expect(retired.anilist.spots.filter((x) => x.access === retired.access)).toEqual([]);
  });

  it('keeps the chapters read before an extra with no number, and never sends fewer', async () => {
    const r = await syncing({ sync: true, auto: true, all: true }, 10);
    await run(r);
    const extra = { pos: { section: 50, block: 0, offset: 0 }, progress: 0.99, line: 'Extra', chapters: 12 };
    await r.b.post('/v1/sync/push', push(r.libraryId, { type: 'read.put', bookId: r.s.id, read: { progress: 0.99, line: '', lastOpened: Date.now(), mark: extra } }));
    await run(r);
    const sent = () => r.anilist.saved.filter((x) => x.access === r.access).map((x) => x.progress);
    expect(sent()).toEqual([9, 12]);
    // A mark saying less than was sent sends nothing.
    const less = { ...extra, chapters: undefined, progress: 0.995 };
    await r.b.post('/v1/sync/push', push(r.libraryId, { type: 'read.put', bookId: r.s.id, read: { progress: 0.995, line: '', lastOpened: Date.now(), mark: less } }));
    await run(r);
    expect(sent()).toEqual([9, 12]);
    const { rows } = await primary.pool.query('SELECT sent FROM tracker_series WHERE library_id = $1', [r.libraryId]);
    expect(rows[0].sent.anilist.read).toBe(12);
  });

  it('completes a list the reader marked finished, though the site counts no chapters', async () => {
    const r = await syncing({ sync: true, auto: true, all: false }, 12);
    r.anilist.lists.set(r.access, new Map([[r.anilistId, { progress: 10, status: 'reading', rereading: false }]]));
    await r.b.post('/v1/sync/push', push(r.libraryId, { type: 'edit.put', bookId: r.s.id, edit: { status: 'completed' } }));
    await run(r);
    expect(r.anilist.saved.filter((x) => x.access === r.access)).toEqual([{ access: r.access, id: r.anilistId, progress: 11, status: 'completed', rereading: false }]);
  });

  it('leaves a paused list it has not read past as it is', async () => {
    const r = await syncing({ sync: true, auto: true, all: false }, 6);
    r.anilist.lists.set(r.access, new Map([[r.anilistId, { progress: 5, status: 'paused', rereading: false }]]));
    await run(r);
    expect(r.anilist.saved.filter((x) => x.access === r.access)).toEqual([]);
  });

  it('keeps Sync now asked until every series is found and sent, a find each', async () => {
    const r = await reader();
    await connect(r.b, 'anilist', `a-${r.libraryId}`);
    await connect(r.b, 'mal', `m-${r.libraryId}`);
    const many = Array.from({ length: 14 }, () => series());
    const puts = many.map((book) => ({ type: 'book.put', book }));
    const reads = many.map((book) => readTo(book.id, 3));
    await r.b.post('/v1/sync/push', push(r.libraryId, ...puts, prefs({ sync: true, auto: false, all: true }), ...reads));
    expect((await r.b.post('/v1/trackers/sync-now')).status).toBe(200);
    const asked = new Map<string, number>();
    const mine = new Set(many.map((b) => b.title));
    let next = Math.floor(Math.random() * 1e8);
    const hands: IdHands = {
      async mangadexLinks() {
        return [];
      },
      async findByName(title) {
        next += 1;
        return { id: next, names: [title] };
      },
      async malIdOf(id) {
        asked.set(String(id), (asked.get(String(id)) ?? 0) + 1);
        return null;
      },
    };
    const askedAt = async () => (await primary.pool.query('SELECT asked_at FROM tracker_links WHERE library_id = $1', [r.libraryId])).rows;
    const found = async () => (await primary.pool.query('SELECT count(*)::int AS n FROM tracker_series WHERE library_id = $1 AND found_at IS NOT NULL', [r.libraryId])).rows[0].n;
    await run(r, hands);
    // Ten finds a run at most, shared with other libraries: some are left, so Sync now still waits.
    expect(await found()).toBeLessThan(14);
    for (const row of await askedAt()) expect(row.asked_at).not.toBeNull();
    for (let i = 0; i < 20 && (await found()) < 14; i += 1) await run(r, hands);
    await run(r, hands);
    expect(await found()).toBe(14);
    for (const row of await askedAt()) expect(row.asked_at).toBeNull();
    expect(r.anilist.saved.filter((x) => x.access === `access-a-${r.libraryId}`).length).toBe(14);
    // Each series' MyAnimeList id was asked once, not again in the same run.
    for (const n of asked.values()) expect(n).toBe(1);
    expect(mine.size).toBe(14);
  });

  it('looks for MyAnimeList ids only for a library with MyAnimeList connected, and not again for one gone', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    await r.b.post('/v1/trackers/series', { series: [{ bookId: r.s.id, anilist: r.anilistId, mal: null, sure: true, listed: r.s.title }] });
    const asked: number[] = [];
    const hands: IdHands = {
      async mangadexLinks() {
        return [];
      },
      async findByName() {
        return null;
      },
      async malIdOf(id) {
        asked.push(id);
        throw new NoSuchSeries('anilist', id);
      },
    };
    await run(r, hands);
    expect(asked.filter((id) => id === r.anilistId)).toEqual([]);
    await connect(r.b, 'mal', `m-${r.libraryId}`);
    for (let i = 0; i < 3; i += 1) await run(r, hands);
    expect(asked.filter((id) => id === r.anilistId)).toEqual([r.anilistId]);
  });

  it('renews a month-long MyAnimeList login in its last days, and an hour-long one only well after it ran out', () => {
    const now = Date.now();
    const day = 86_400_000;
    expect(renewDue(new Date(now + 31 * day), now)).toBe(false);
    expect(renewDue(new Date(now + 12 * day), now)).toBe(false);
    expect(renewDue(new Date(now + 10 * day), now)).toBe(true);
    expect(renewDue(new Date(now + 2 * day), now)).toBe(true);
    expect(renewDue(new Date(now + 3_600_000), now)).toBe(false);
    expect(renewDue(new Date(now - 19 * day), now)).toBe(false);
    expect(renewDue(new Date(now - 21 * day), now)).toBe(true);
  });

  it('renews a month-long MyAnimeList login at day 25, unused', async () => {
    const r = await reader();
    const code = randomUUID();
    await keepLink(primary.pool, env.KEY_PEPPER, r.libraryId, 'mal', 'someone', { access: `access-${code}`, refresh: `refresh-${code}`, expiresAt: new Date(Date.now() + 6 * 86_400_000) });
    const before = r.mal.renewed();
    await run(r);
    expect(r.mal.renewed()).toBeGreaterThan(before);
  });

  it('renews a MyAnimeList login before it runs out', async () => {
    const r = await reader();
    const code = randomUUID();
    await keepLink(primary.pool, env.KEY_PEPPER, r.libraryId, 'mal', 'someone', { access: `access-${code}`, refresh: `refresh-${code}`, expiresAt: new Date(Date.now() - 21 * 86_400_000) });
    const before = r.mal.renewed();
    await run(r);
    expect(r.mal.renewed()).toBeGreaterThan(before);
    const { rows } = await primary.pool.query('SELECT expires_at FROM tracker_links WHERE library_id = $1', [r.libraryId]);
    expect(rows[0].expires_at.getTime()).toBeGreaterThan(Date.now());
  });
});

describe('a big list', () => {
  /** A reader with AniList connected and `n` series read, their ids known. */
  async function bigList(n: number, trackers: Record<string, boolean>) {
    const r = await reader();
    const code = randomUUID();
    await connect(r.b, 'anilist', code);
    const many = Array.from({ length: n }, () => series());
    const puts = many.map((book) => ({ type: 'book.put', book }));
    const reads = many.map((book) => readTo(book.id, 3));
    await r.b.post('/v1/sync/push', push(r.libraryId, ...puts, prefs(trackers), ...reads));
    const first = Math.floor(Math.random() * 1e8);
    const ids = many.map((_, i) => first + i);
    await r.b.post('/v1/trackers/series', { series: many.map((book, i) => ({ bookId: book.id, anilist: ids[i], mal: null, sure: true, listed: book.title })) });
    const access = `access-${code}`;
    const looks = () => r.anilist.spots.filter((x) => x.access === access).map((x) => x.id);
    const askedAt = async () => (await primary.pool.query<{ asked_at: Date | null }>('SELECT asked_at FROM tracker_links WHERE library_id = $1', [r.libraryId])).rows[0].asked_at;
    return { ...r, many, ids, access, looks, askedAt };
  }

  /** AniList as it paces its callers: this many looks a run, then busy till the next. */
  function pacedSites(r: { anilist: Site; mal: Site }, access: string, perRun: number) {
    let left = perRun;
    const anilist: Site = {
      ...r.anilist,
      async spot(token, id) {
        if (token === access) {
          if (left === 0) throw new SiteAway('anilist', 'busy');
          left -= 1;
        }
        return r.anilist.spot(token, id);
      },
    };
    const nextRun = () => {
      left = perRun;
    };
    return { sites: { anilist, mal: r.mal }, nextRun };
  }

  it.each([{ auto: true }, { auto: false }])('is looked at whole by one Sync now, each run going on where the last stopped ($auto)', async ({ auto }) => {
    const r = await bigList(50, { sync: true, auto, all: true });
    const paced = pacedSites(r, r.access, 20);
    if (auto) {
      // Everything sent already: Sync now looks at each once more.
      for (let i = 0; i < 3; i += 1) {
        paced.nextRun();
        await run(paced.sites);
      }
      expect(new Set(r.looks()).size).toBe(50);
      r.anilist.spots.length = 0;
    }
    await r.b.post('/v1/trackers/sync-now');
    for (let i = 0; i < 3; i += 1) {
      expect(await r.askedAt()).not.toBeNull();
      paced.nextRun();
      await run(paced.sites);
    }
    expect(r.looks()).toHaveLength(50);
    expect(new Set(r.looks())).toEqual(new Set(r.ids));
    expect(await r.askedAt()).toBeNull();
    // Asked for again, it's all looked at again.
    await r.b.post('/v1/trackers/sync-now');
    paced.nextRun();
    await run(paced.sites);
    expect(r.looks()).toHaveLength(70);
  });

  it('is looked at from the start when Sync now is asked again, as Sync all turned on does', async () => {
    const r = await bigList(4, { sync: true, auto: false, all: false });
    const paced = pacedSites(r, r.access, 3);
    await r.b.post('/v1/trackers/sync-now');
    await run(paced.sites);
    // Three looked at and left off a list they aren't on.
    expect(r.looks()).toHaveLength(3);
    expect(r.anilist.saved.filter((x) => x.access === r.access)).toEqual([]);
    await r.b.post('/v1/sync/push', push(r.libraryId, prefs({ sync: true, auto: false, all: true })));
    await r.b.post('/v1/trackers/sync-now');
    for (let i = 0; i < 2; i += 1) {
      paced.nextRun();
      await run(paced.sites);
    }
    expect(new Set(r.anilist.saved.filter((x) => x.access === r.access).map((x) => x.id))).toEqual(new Set(r.ids));
    expect(await r.askedAt()).toBeNull();
  });

  it('sends a series read on during Sync now though it was looked at already', async () => {
    const r = await bigList(3, { sync: true, auto: false, all: true });
    const paced = pacedSites(r, r.access, 2);
    await r.b.post('/v1/trackers/sync-now');
    await run(paced.sites);
    const [done] = r.looks();
    const at = r.ids.indexOf(done);
    await r.b.post('/v1/sync/push', push(r.libraryId, readTo(r.many[at].id, 9)));
    paced.nextRun();
    await run(paced.sites);
    expect(r.anilist.lists.get(r.access)!.get(done)!.progress).toBe(8);
    expect(await r.askedAt()).toBeNull();
  });

  it('with Auto Sync off, goes only to the sites still to finish Sync now', async () => {
    const r = await syncing({ sync: true, auto: false, all: true });
    await connect(r.b, 'mal', `m${r.anilistId}`);
    r.anilist.fail.spot = new SiteAway('anilist', 'busy');
    await r.b.post('/v1/trackers/sync-now');
    await run(r);
    const toMal = () => r.mal.saved.filter((x) => x.id === r.anilistId + 1).map((x) => x.progress);
    expect(toMal()).toEqual([5]);
    // MyAnimeList is done; AniList still waits, and a chapter read since goes to it alone.
    await r.b.post('/v1/sync/push', push(r.libraryId, readTo(r.s.id, 9)));
    r.anilist.fail.spot = null;
    await run(r);
    expect(toMal()).toEqual([5]);
    expect(r.anilist.saved.filter((x) => x.access === r.access).map((x) => x.progress)).toEqual([8]);
  });
});

describe('a series one list always fails', () => {
  const MINUTE = 60_000;

  it('doesn’t keep the series after it from their list, and holds up Sync now only a while', async () => {
    const r = await reader();
    const code = randomUUID();
    await connect(r.b, 'anilist', code);
    const access = `access-${code}`;
    const bad = series();
    const good = series();
    const read = (bookId: string, lastOpened: number) => ({ type: 'read.put', bookId, read: { progress: 0.03, line: '', lastOpened, mark: at(3, 0.03) } });
    await r.b.post('/v1/sync/push', push(r.libraryId,
      { type: 'book.put', book: bad },
      { type: 'book.put', book: good },
      prefs({ sync: true, auto: false, all: true }),
      read(bad.id, Date.now()),
      read(good.id, Date.now() - MINUTE),
    ));
    const badId = Math.floor(Math.random() * 1e8);
    await r.b.post('/v1/trackers/series', {
      series: [bad, good].map((book, i) => ({ bookId: book.id, anilist: badId + i, mal: null, sure: true, listed: book.title })),
    });
    let tries = 0;
    const anilist: Site = {
      ...r.anilist,
      async spot(token, id) {
        if (id !== badId) return r.anilist.spot(token, id);
        tries += 1;
        throw new SiteAway('anilist', 'answered 500');
      },
    };
    await r.b.post('/v1/trackers/sync-now');
    const start = Date.now() + MINUTE;
    const rests = new Rests();
    const sites = { anilist, mal: r.mal };
    const sent = () => r.anilist.saved.filter((x) => x.access === access).map((x) => x.id);
    await run(sites, null, start, rests);
    expect(sent()).toEqual([]);
    await run(sites, null, start + MINUTE, rests);
    expect(sent()).toEqual([badId + 1]);
    const asked = async () => (await r.b.get('/v1/trackers')).body.asked as boolean;
    expect(await asked()).toBe(true);
    let minutes = 2;
    while (minutes < 30 && (await asked())) {
      await run(sites, null, start + minutes * MINUTE, rests);
      minutes += 1;
    }
    expect(await asked()).toBe(false);
    expect(tries).toBe(3);
    // The login still works, and a new Sync now tries the series again at once.
    await r.b.post('/v1/trackers/sync-now');
    await run({ anilist: r.anilist, mal: r.mal }, null, Date.now() + 2 * MINUTE, new Rests());
    expect(sent()).toContain(badId);
  });

  it('starts its rests over once the list answers for it', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    const rests = new Rests();
    const start = Date.now();
    const looks = () => r.anilist.spots.filter((x) => x.access === r.access).length;
    const at = async (minute: number, fails: boolean) => {
      r.anilist.fail.spot = fails ? new SiteAway('anilist', 'answered 500') : null;
      const before = looks();
      await run(r, null, start + minute * MINUTE, rests);
      return looks() - before;
    };
    // Fails twice, so it rests 2 minutes, then 4, and is answered.
    expect(await at(0, true)).toBe(1);
    expect(await at(2, true)).toBe(1);
    expect(await at(5, false)).toBe(0);
    expect(await at(6, false)).toBe(1);
    // Read further and failing again: 2 minutes.
    await r.b.post('/v1/sync/push', push(r.libraryId, readTo(r.s.id, 9)));
    expect(await at(10, true)).toBe(1);
    expect(await at(12, false)).toBe(1);
    expect(r.anilist.lists.get(r.access)!.get(r.anilistId)!.progress).toBe(8);
  });

  it('isn’t put aside for a site only too busy to be asked', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    const rests = new Rests();
    const start = Date.now();
    r.anilist.fail.spot = new SiteBusy('anilist');
    for (let i = 0; i < 4; i += 1) await run(r, null, start + i * MINUTE, rests);
    r.anilist.fail.spot = null;
    await run(r, null, start + 4 * MINUTE, rests);
    expect(r.anilist.saved.filter((x) => x.access === r.access)).toHaveLength(1);
  });
});

describe('a login connected again', () => {
  const paused = (bookId: string) => ({ type: 'edit.put', bookId, edit: { status: 'paused' } });

  it('gets a paused series read past its list as being read', async () => {
    const r = await syncing({ sync: true, auto: true, all: false }, 6);
    r.anilist.lists.set(r.access, new Map([[r.anilistId, { progress: 5, status: 'paused', rereading: false }]]));
    await r.b.post('/v1/sync/push', push(r.libraryId, paused(r.s.id)));
    await run(r);
    expect(r.anilist.saved.filter((x) => x.access === r.access)).toEqual([]);
    // Disconnected, read on, connected again: what was sent before is forgotten, the list is not.
    await r.b.del('/v1/trackers/anilist');
    await r.b.post('/v1/sync/push', push(r.libraryId, readTo(r.s.id, 9)));
    await connect(r.b, 'anilist', r.access.slice('access-'.length));
    await run(r);
    expect(r.anilist.saved.filter((x) => x.access === r.access)).toEqual([{ access: r.access, id: r.anilistId, progress: 8, status: 'reading', rereading: false }]);
    // Later runs leave it so.
    await run(r);
    await run(r);
    expect(r.anilist.lists.get(r.access)!.get(r.anilistId)).toEqual({ progress: 8, status: 'reading', rereading: false });
    expect(r.anilist.saved.filter((x) => x.access === r.access)).toHaveLength(1);
  });

  it('keeps a paused series paused where the list is as far, and one not on it yet', async () => {
    const r = await syncing({ sync: true, auto: true, all: true }, 6);
    r.anilist.lists.set(r.access, new Map([[r.anilistId, { progress: 5, status: 'paused', rereading: false }]]));
    const other = series();
    await r.b.post('/v1/sync/push', push(r.libraryId, { type: 'book.put', book: other }, readTo(other.id, 4), paused(r.s.id), paused(other.id)));
    await r.b.post('/v1/trackers/series', { series: [{ bookId: other.id, anilist: r.anilistId + 3, mal: null, sure: true, listed: other.title }] });
    await run(r);
    expect(r.anilist.saved.filter((x) => x.access === r.access)).toEqual([{ access: r.access, id: r.anilistId + 3, progress: 3, status: 'paused', rereading: false }]);
  });

  it('isn’t broken by the old token failing after it', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    const fresh = randomUUID();
    const anilist: Site = {
      ...r.anilist,
      async spot(token, id) {
        if (token !== r.access) return r.anilist.spot(token, id);
        // The reader connects again while the run still holds the old token.
        await connect(r.b, 'anilist', fresh);
        throw new TokenGone('anilist');
      },
    };
    await run({ anilist, mal: r.mal });
    expect((await r.b.get('/v1/trackers')).body.links).toEqual([{ tracker: 'anilist', user: `user-${fresh}`, broken: false }]);
    await run({ anilist, mal: r.mal });
    expect(r.anilist.saved.filter((x) => x.access === `access-${fresh}`).map((x) => x.progress)).toEqual([5]);
  });
});

describe('a series that can’t be looked up', () => {
  const MINUTE = 60_000;
  /** Taken out of the runs of the tests after this one, which share the database. */
  const retire = (libraryId: string) => primary.pool.query('UPDATE libraries SET retired_at = now() WHERE id = $1', [libraryId]);

  it('rests longer each time it fails, an hour at most, and starts over once it’s answered', () => {
    const rests = new Rests();
    let now = 0;
    expect(rests.resting('a', now)).toBe(false);
    const waits: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      rests.failed('a', now);
      const from = now;
      while (rests.resting('a', now)) now += MINUTE;
      waits.push((now - from) / MINUTE);
    }
    expect(waits).toEqual([2, 4, 8, 16, 32, 60, 60, 60]);
    expect(rests.resting('b', now)).toBe(false);
    rests.answered('a');
    rests.failed('a', now);
    expect(rests.resting('a', now + 2 * MINUTE - 1)).toBe(true);
    expect(rests.resting('a', now + 2 * MINUTE)).toBe(false);
  });

  it('holds up a Sync now for three tries, and is tried again at once by a new one', () => {
    const rests = new Rests();
    expect(rests.givenUp('a', 10)).toBe(false);
    rests.failed('a', 11);
    rests.failed('a', 12);
    expect(rests.givenUp('a', 10)).toBe(false);
    rests.failed('a', 13);
    expect(rests.givenUp('a', 10)).toBe(true);
    expect(rests.givenUp('a', null)).toBe(true);
    expect(rests.resting('a', 14, 10)).toBe(true);
    // Sync now pressed since: tried again whatever it rests, and waited for till it is.
    expect(rests.resting('a', 21, 20)).toBe(false);
    expect(rests.givenUp('a', 20)).toBe(false);
    rests.failed('a', 21);
    expect(rests.givenUp('a', 20)).toBe(true);
  });

  it('never keeps the others from their turn, nor Sync now from ending', async () => {
    const r = await reader();
    await connect(r.b, 'anilist', `a-${r.libraryId}`);
    // More than one run's lookups, all read later than the one that can be found.
    const good = series();
    const bad = Array.from({ length: 12 }, () => series());
    const refused = new Set(bad.map((b) => b.title));
    const read = (bookId: string, lastOpened: number) => ({ type: 'read.put', bookId, read: { progress: 0.03, line: '', lastOpened, mark: at(3, 0.03) } });
    await r.b.post('/v1/sync/push', push(r.libraryId,
      { type: 'book.put', book: good },
      ...bad.map((book) => ({ type: 'book.put', book })),
      prefs({ sync: true, auto: false, all: true }),
      read(good.id, Date.now() - 60_000),
      ...bad.map((book) => read(book.id, Date.now())),
    ));
    await r.b.post('/v1/trackers/sync-now');
    const tried = new Map<string, number>();
    const goodId = Math.floor(Math.random() * 1e8);
    const hands: IdHands = {
      async mangadexLinks() {
        return [];
      },
      async findByName(title) {
        tried.set(title, (tried.get(title) ?? 0) + 1);
        if (refused.has(title)) throw new Error('refused');
        if (title === good.title) return { id: goodId, names: [title] };
        return null;
      },
      async malIdOf() {
        return null;
      },
    };
    const rests = new Rests();
    // Well after Sync now was asked, whatever the database's clock says.
    const start = Date.now() + MINUTE;
    const sent = () => r.anilist.saved.filter((x) => x.access === `access-a-${r.libraryId}`).map((x) => x.id);
    const askedAt = async () => (await primary.pool.query<{ asked_at: Date | null }>('SELECT asked_at FROM tracker_links WHERE library_id = $1', [r.libraryId])).rows[0].asked_at;
    let minutes = 0;
    while (minutes < 10 && sent().length === 0) {
      await run(r, hands, start + minutes * MINUTE, rests);
      minutes += 1;
    }
    expect(sent()).toEqual([goodId]);
    // Tried a few times each, then Sync now ends without them; with Auto Sync off nothing more is asked.
    while (minutes < 30 && (await askedAt()) !== null) {
      await run(r, hands, start + minutes * MINUTE, rests);
      minutes += 1;
    }
    expect(await askedAt()).toBeNull();
    for (const b of bad) expect(tried.get(b.title), b.title).toBe(3);
    await retire(r.libraryId);
  });

  it('is looked for again in a week when it’s gone, and starts its rests over once it’s answered', async () => {
    const r = await reader();
    await connect(r.b, 'anilist', `a-${r.libraryId}`);
    const s = series();
    await r.b.post('/v1/sync/push', push(r.libraryId, { type: 'book.put', book: s }, prefs({ sync: true, auto: true, all: true }), readTo(s.id, 3)));
    let answer: Error = new Error('odd');
    let looks = 0;
    const hands: IdHands = {
      async mangadexLinks() {
        return [];
      },
      async findByName(title) {
        if (title !== s.title) return null;
        looks += 1;
        throw answer;
      },
      async malIdOf() {
        return null;
      },
    };
    const rests = new Rests();
    const start = Date.now() + MINUTE;
    const at = async (minute: number, next: Error) => {
      answer = next;
      const before = looks;
      await run(r, hands, start + minute * MINUTE, rests);
      return looks - before;
    };
    const gone = new ApiError(404, 'manga_not_found', 'Gone.');
    const WEEK = 7 * 24 * 60 + 1;
    expect(await at(0, new Error('odd'))).toBe(1);
    expect(await at(2, new Error('odd'))).toBe(1);
    expect(await at(6, gone)).toBe(1);
    expect(await at(30, gone)).toBe(0);
    expect(await at(60 * 24, gone)).toBe(0);
    // A week on it's looked for once more, and a failure rests 2 minutes again.
    expect(await at(WEEK, new Error('odd'))).toBe(1);
    expect(await at(WEEK + 1, gone)).toBe(0);
    expect(await at(WEEK + 2, gone)).toBe(1);
    await retire(r.libraryId);
  });

  it('doesn’t hold back the MyAnimeList and MangaBaka ids of others either', async () => {
    const r = await reader();
    await connect(r.b, 'mal', `m-${r.libraryId}`);
    await connect(r.b, 'mangabaka', `b-${r.libraryId}`);
    const good = series();
    const bad = Array.from({ length: 12 }, () => series());
    const goodId = Math.floor(Math.random() * 1e8);
    const badIds = new Set(bad.map((_, i) => goodId + 10 + i));
    const read = (bookId: string, lastOpened: number) => ({ type: 'read.put', bookId, read: { progress: 0.03, line: '', lastOpened, mark: at(3, 0.03) } });
    await r.b.post('/v1/sync/push', push(r.libraryId,
      { type: 'book.put', book: good },
      ...bad.map((book) => ({ type: 'book.put', book })),
      prefs({ sync: true, auto: true, all: true }),
      read(good.id, Date.now() - 60_000),
      ...bad.map((book) => read(book.id, Date.now())),
    ));
    await r.b.post('/v1/trackers/series', {
      series: [
        { bookId: good.id, anilist: goodId, mal: null, sure: true, listed: good.title },
        ...bad.map((book, i) => ({ bookId: book.id, anilist: goodId + 10 + i, mal: null, sure: true, listed: book.title })),
      ],
    });
    const hands: IdHands = {
      async mangadexLinks() {
        return [];
      },
      async findByName() {
        return null;
      },
      async malIdOf(id) {
        if (badIds.has(id)) throw new Error('refused');
        return id + 1;
      },
    };
    const looked = r.mangabaka.idOf;
    const mangabaka = {
      ...r.mangabaka,
      async idOf(anilist: number | null, mal: number | null) {
        if (anilist !== null && badIds.has(anilist)) throw new Error('refused');
        await looked(anilist, mal);
        return (anilist ?? 0) + 2;
      },
    };
    const rests = new Rests();
    const start = Date.now();
    const toMal = () => r.mal.saved.filter((x) => x.access === `access-m-${r.libraryId}`).map((x) => x.id);
    const toBaka = () => r.mangabaka.saved.filter((x) => x.access === `access-b-${r.libraryId}`).map((x) => x.id);
    for (let minutes = 0; minutes < 12; minutes += 1) {
      await run({ anilist: r.anilist, mal: r.mal, mangabaka }, hands, start + minutes * MINUTE, rests);
    }
    expect(toMal()).toEqual([goodId + 1]);
    expect(toBaka()).toEqual([goodId + 2]);
    await retire(r.libraryId);
  });
});

/** A reader with MangaBaka connected and `n` series read, each with an AniList id, sure or not. */
async function withBaka(n: number, sure = true) {
  const r = await reader();
  await connect(r.b, 'mangabaka', `b-${r.libraryId}`);
  const many = Array.from({ length: n }, () => series());
  const puts = many.map((book) => ({ type: 'book.put', book }));
  const reads = many.map((book) => readTo(book.id, 3));
  await r.b.post('/v1/sync/push', push(r.libraryId, ...puts, prefs({ sync: true, auto: true, all: true }), ...reads));
  const first = Math.floor(Math.random() * 1e8);
  const ids = many.map((_, i) => first + i * 2);
  const found = many.map((book, i) => ({ bookId: book.id, anilist: ids[i], mal: null, sure, listed: book.title }));
  await r.b.post('/v1/trackers/series', { series: found });
  return { ...r, many, ids };
}

/** How many times MangaBaka was asked for these AniList ids. */
function lookedFor(baka: ReturnType<typeof fakeBaka>, ids: number[]): number {
  return baka.looked.filter(([anilist]) => anilist !== null && ids.includes(anilist)).length;
}

describe('MangaBaka in the sync', () => {
  it('connects, and finds a series by its AniList id to send it', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    const bakaCode = randomUUID();
    expect((await connect(r.b, 'mangabaka', bakaCode)).status).toBe(200);
    const bakaId = r.anilistId + 5;
    r.mangabaka.ids.set(`a${r.anilistId}`, bakaId);
    for (let i = 0; i < 5; i += 1) await run(r);
    const sent = r.mangabaka.saved.filter((x) => x.access === `access-${bakaCode}`);
    expect(sent).toEqual([{ access: `access-${bakaCode}`, id: bakaId, progress: 5, status: 'reading', rereading: false }]);
    const { rows } = await primary.pool.query('SELECT mangabaka_id FROM tracker_series WHERE library_id = $1 AND book_id = $2', [r.libraryId, r.s.id]);
    expect(rows[0].mangabaka_id).toBe(bakaId);
    // Found once: not asked again.
    expect(r.mangabaka.looked.filter(([a]) => a === r.anilistId).length).toBe(1);
  });

  it('asks again only a week after finding none, and never without MangaBaka connected', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    await run(r);
    expect(r.mangabaka.looked.filter(([a]) => a === r.anilistId)).toEqual([]);
    await connect(r.b, 'mangabaka', randomUUID());
    for (let i = 0; i < 5; i += 1) await run(r);
    expect(r.mangabaka.looked.filter(([a]) => a === r.anilistId).length).toBe(1);
    await run(r, null, Date.now() + 8 * 86_400_000);
    expect(r.mangabaka.looked.filter(([a]) => a === r.anilistId).length).toBe(2);
  });

  it('asks MangaBaka again by an import’s new ids', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    await connect(r.b, 'mangabaka', randomUUID());
    for (let i = 0; i < 5; i += 1) await run(r);
    await r.b.post('/v1/trackers/series', { series: [{ bookId: r.s.id, anilist: r.anilistId + 1, mal: null, sure: true, listed: r.s.title }] });
    for (let i = 0; i < 5; i += 1) await run(r);
    expect(r.mangabaka.looked).toContainEqual([r.anilistId + 1, null]);
  });

  it('never looks up a series the reader hasn’t checked yet', async () => {
    const r = await withBaka(1, false);
    await run(r);
    expect(lookedFor(r.mangabaka, r.ids)).toBe(0);
  });

  it('looks up 10 series a run at most, each once', async () => {
    const r = await withBaka(14);
    const perRun: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const before = lookedFor(r.mangabaka, r.ids);
      await run(r);
      perRun.push(lookedFor(r.mangabaka, r.ids) - before);
    }
    expect(Math.max(...perRun)).toBeLessThanOrEqual(10);
    expect(lookedFor(r.mangabaka, r.ids)).toBe(14);
    for (const id of r.ids) expect(lookedFor(r.mangabaka, [id])).toBe(1);
  });

  it('leaves MangaBaka alone for the run once it’s away, and asks again at the next', async () => {
    const r = await withBaka(3);
    r.mangabaka.refuse.look = true;
    await run(r);
    expect(lookedFor(r.mangabaka, r.ids)).toBe(1);
    r.mangabaka.refuse.look = false;
    await run(r);
    expect(lookedFor(r.mangabaka, r.ids)).toBe(4);
  });

  it('forgets a MangaBaka id found by old ids when an import gives new ones', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    await connect(r.b, 'mangabaka', randomUUID());
    r.mangabaka.ids.set(`a${r.anilistId}`, r.anilistId + 5);
    for (let i = 0; i < 5; i += 1) await run(r);
    r.mangabaka.ids.set(`a${r.anilistId + 1}`, r.anilistId + 6);
    await r.b.post('/v1/trackers/series', { series: [{ bookId: r.s.id, anilist: r.anilistId + 1, mal: null, sure: true, listed: r.s.title }] });
    for (let i = 0; i < 5; i += 1) await run(r);
    const { rows } = await primary.pool.query('SELECT mangabaka_id FROM tracker_series WHERE library_id = $1 AND book_id = $2', [r.libraryId, r.s.id]);
    expect(rows[0].mangabaka_id).toBe(r.anilistId + 6);
  });
});

describe('a MangaBaka login renewed', () => {
  /** MangaBaka of our own whose refresh tokens each work once, as MangaBaka's do, renewing slowly enough for two to meet. */
  function onceOnly() {
    const used = new Set<string>();
    let renewals = 0;
    const site: Site = {
      ...fakeSite('mangabaka'),
      async renew(refresh) {
        await new Promise((done) => setTimeout(done, 30));
        if (used.has(refresh)) throw new TokenGone('mangabaka');
        used.add(refresh);
        renewals += 1;
        return { access: `access-new${renewals}`, refresh: `refresh-new${renewals}`, expiresAt: new Date(Date.now() + 3_600_000) };
      },
    };
    return { site, renewals: () => renewals };
  }

  /** A reader whose MangaBaka login has run out, and two readings of it, as the list and the sync each take one. */
  async function runOut() {
    const r = await reader();
    await keepLink(primary.pool, env.KEY_PEPPER, r.libraryId, 'mangabaka', 'someone', { access: 'access-old', refresh: 'refresh-old', expiresAt: new Date(Date.now() - 60_000) });
    const one = await workingLink(primary.pool, r.libraryId, 'mangabaka');
    const two = await workingLink(primary.pool, r.libraryId, 'mangabaka');
    return { ...r, one: one!, two: two! };
  }

  it('renews once when two ask at once, and both get the new token', async () => {
    const r = await runOut();
    const baka = onceOnly();
    const got = await Promise.all([
      accessFor(primary.pool, env.KEY_PEPPER, r.one, baka.site, Date.now()),
      accessFor(primary.pool, env.KEY_PEPPER, r.two, baka.site, Date.now()),
    ]);
    expect(got).toEqual(['access-new1', 'access-new1']);
    expect(baka.renewals()).toBe(1);
    const { rows } = await primary.pool.query('SELECT broken_at FROM tracker_links WHERE library_id = $1', [r.libraryId]);
    expect(rows[0].broken_at).toBeNull();
    // Each reading of the link now holds the new tokens: the next renewal uses the new refresh token.
    expect(r.one.refreshSealed).toBe(r.two.refreshSealed);
  });

  it('renews with the newest refresh token, though the link was read before another renewed it', async () => {
    const r = await runOut();
    const baka = onceOnly();
    await accessFor(primary.pool, env.KEY_PEPPER, r.one, baka.site, Date.now());
    // Run out again; the second reading still holds the old, used refresh token.
    await primary.pool.query('UPDATE tracker_links SET expires_at = now() - interval \'1 minute\' WHERE library_id = $1', [r.libraryId]);
    expect(await accessFor(primary.pool, env.KEY_PEPPER, r.two, baka.site, Date.now())).toBe('access-new2');
    expect(baka.renewals()).toBe(2);
  });

  it('says a login disconnected or broken meanwhile is gone, and renews nothing', async () => {
    const r = await runOut();
    const baka = onceOnly();
    await primary.pool.query('UPDATE tracker_links SET broken_at = now() WHERE library_id = $1', [r.libraryId]);
    await expect(accessFor(primary.pool, env.KEY_PEPPER, r.one, baka.site, Date.now())).rejects.toBeInstanceOf(TokenGone);
    await primary.pool.query('DELETE FROM tracker_links WHERE library_id = $1', [r.libraryId]);
    await expect(accessFor(primary.pool, env.KEY_PEPPER, r.two, baka.site, Date.now())).rejects.toBeInstanceOf(TokenGone);
    expect(baka.renewals()).toBe(0);
  });
});

describe('a series’ MangaBaka id kept', () => {
  const idOf = async (libraryId: string, bookId: string) => {
    const { rows } = await primary.pool.query('SELECT mangabaka_id, mangabaka_at FROM tracker_series WHERE library_id = $1 AND book_id = $2', [libraryId, bookId]);
    return rows[0] as { mangabaka_id: number | null; mangabaka_at: Date | null };
  };

  it('stays when an import names the series again by the same ids', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    await connect(r.b, 'mangabaka', randomUUID());
    r.mangabaka.ids.set(`a${r.anilistId}`, r.anilistId + 5);
    for (let i = 0; i < 5; i += 1) await run(r);
    expect((await idOf(r.libraryId, r.s.id)).mangabaka_id).toBe(r.anilistId + 5);
    const asked = r.mangabaka.looked.length;
    await r.b.post('/v1/trackers/series', { series: [{ bookId: r.s.id, anilist: r.anilistId, mal: r.anilistId + 1, sure: true, listed: r.s.title }] });
    const kept = await idOf(r.libraryId, r.s.id);
    expect(kept.mangabaka_id).toBe(r.anilistId + 5);
    expect(kept.mangabaka_at).not.toBeNull();
    for (let i = 0; i < 5; i += 1) await run(r);
    expect(r.mangabaka.looked.length).toBe(asked);
  });

  it('comes with a MangaBaka import, and is sent to without asking MangaBaka for it', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    const bakaCode = randomUUID();
    await connect(r.b, 'mangabaka', bakaCode);
    const bakaId = r.anilistId + 7;
    await r.b.post('/v1/trackers/series', { series: [{ bookId: r.s.id, anilist: r.anilistId, mal: null, mangabaka: bakaId, sure: true, listed: r.s.title }] });
    const kept = await idOf(r.libraryId, r.s.id);
    expect(kept.mangabaka_id).toBe(bakaId);
    expect(kept.mangabaka_at).not.toBeNull();
    for (let i = 0; i < 5; i += 1) await run(r);
    expect(r.mangabaka.looked.filter(([a]) => a === r.anilistId)).toEqual([]);
    expect(r.mangabaka.saved.filter((x) => x.access === `access-${bakaCode}`).map((x) => x.id)).toEqual([bakaId]);
    // Another import naming it by new ids, with no MangaBaka id: forgotten, to be found again.
    await r.b.post('/v1/trackers/series', { series: [{ bookId: r.s.id, anilist: r.anilistId + 1, mal: null, sure: true, listed: r.s.title }] });
    expect(await idOf(r.libraryId, r.s.id)).toEqual({ mangabaka_id: null, mangabaka_at: null });
  });

  it('comes in the sync’s push too, and an odd one is refused', async () => {
    const r = await reader();
    const s = series();
    const put = (mangabaka: unknown) => push(r.libraryId, { type: 'book.put', book: s }, { type: 'tracker.put', series: [{ bookId: s.id, anilist: 3, mal: null, mangabaka, sure: true, listed: 'X' }] });
    expect((await r.b.post('/v1/sync/push', put(41))).body.rejected).toEqual([]);
    expect((await idOf(r.libraryId, s.id)).mangabaka_id).toBe(41);
    for (const odd of [0, -1, 1.5, '41', 2 ** 31]) {
      const refused = await r.b.post('/v1/sync/push', put(odd));
      expect(refused.body.rejected.map((x: { code: string }) => x.code)).toEqual(['bad_change']);
    }
    expect((await idOf(r.libraryId, s.id)).mangabaka_id).toBe(41);
  });
});

describe('a series MangaBaka refuses', () => {
  it('is not asked about again until the reader reads on, and the login stays', async () => {
    const r = await syncing({ sync: true, auto: true, all: true });
    const bakaCode = randomUUID();
    await connect(r.b, 'mangabaka', bakaCode);
    await r.b.post('/v1/trackers/series', { series: [{ bookId: r.s.id, anilist: r.anilistId, mal: null, mangabaka: r.anilistId + 9, sure: true, listed: r.s.title }] });
    r.mangabaka.fail.spot = new SeriesRefused('mangabaka', r.anilistId + 9);
    await run(r);
    const spotted = () => r.mangabaka.spots.filter((x) => x.access === `access-${bakaCode}`).length;
    expect(spotted()).toBe(1);
    await run(r);
    expect(spotted()).toBe(1);
    const links = (await r.b.get('/v1/trackers')).body.links as Array<{ tracker: string; broken: boolean }>;
    expect(links.find((l) => l.tracker === 'mangabaka')?.broken).toBe(false);
    // AniList still got it.
    expect(r.anilist.saved.filter((x) => x.access === r.access).length).toBe(1);
  });
});

describe('asking for another tracker', () => {
  const admin = { authorization: `Bearer ${env.ADMIN_TOKEN}` };
  const ask = (b: Reader, name: unknown) => b.post('/v1/trackers/ask', { name });

  it('keeps any name as typed, its spaces made one, and the same name in any case once', async () => {
    const { b } = await reader();
    const name = `Kitsu ${randomUUID().slice(0, 8)}`;
    expect((await ask(b, `  ${name.replace(' ', '   ')}  `)).status).toBe(200);
    expect((await ask(b, name.toUpperCase())).status).toBe(200);
    expect((await b.get('/v1/trackers')).body.requested).toEqual([name]);
    expect((await ask(b, 'ünïcödé · トラッカー')).status).toBe(200);
    expect((await b.get('/v1/trackers')).body.requested).toEqual([name, 'ünïcödé · トラッカー']);
  });

  it('refuses an empty, too long or odd name', async () => {
    const { b } = await reader();
    for (const bad of ['', '   ', 'x'.repeat(81), 5, null, ['Kitsu']]) {
      expect((await ask(b, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await ask(b, 'x'.repeat(80))).status).toBe(200);
    expect((await b.post('/v1/trackers/ask', 'not json')).status).toBe(400);
  });

  it('refuses a tracker offered already, by any of its names', async () => {
    const { b } = await reader();
    for (const here of ['AniList', 'MAL', 'MyAnimeList', ' mangabaka ', 'Manga  Baka']) {
      const r = await ask(b, here);
      expect(r.status, here).toBe(409);
      expect(r.body.code).toBe('tracker_offered');
    }
    expect((await b.get('/v1/trackers')).body.requested).toEqual([]);
  });

  it('needs a library, and takes 10 asks a minute', async () => {
    expect((await browser().post('/v1/trackers/ask', { name: 'Kitsu' })).status).toBe(401);
    const { b } = await reader();
    for (let i = 0; i < 10; i += 1) expect((await ask(b, `Tracker ${i}`)).status).toBe(200);
    expect((await ask(b, 'Tracker 10')).status).toBe(429);
  });

  it('shows the owner each name once with how many libraries asked, and Done clears it for all', async () => {
    const one = await reader();
    const two = await reader();
    const name = `Shikimori ${randomUUID().slice(0, 8)}`;
    await ask(one.b, name);
    await ask(two.b, name.toLowerCase());
    const b = browser();
    expect((await b.get('/admin/trackers/asks')).status).toBe(401);
    const rows = (await b.get('/admin/trackers/asks', admin)).body.rows as Array<{ key: string; name: string; libraries: number; first: string; last: string }>;
    const row = rows.find((x) => x.key === name.toLowerCase());
    expect(row).toMatchObject({ name, libraries: 2 });
    expect(Date.parse(row!.first)).toBeLessThanOrEqual(Date.parse(row!.last));
    expect((await b.post('/admin/trackers/asks/done', { keys: [] }, admin)).status).toBe(400);
    expect((await b.post('/admin/trackers/asks/done', { keys: [name.toLowerCase()] })).status).toBe(401);
    // The admin page's Needs counts each name once.
    const asked = async () => (await b.get('/admin/status', admin)).body.trackerAsks as number;
    const before = await asked();
    expect(before).toBeGreaterThanOrEqual(1);
    const done = await b.post('/admin/trackers/asks/done', { keys: [name.toLowerCase()] }, admin);
    expect(done.body).toEqual({ done: 2 });
    expect(await asked()).toBe(before - 1);
    expect((await one.b.get('/v1/trackers')).body.requested).toEqual([]);
    expect((await two.b.get('/v1/trackers')).body.requested).toEqual([]);
    // Asked again after Done, it's new.
    await ask(one.b, name);
    expect((await one.b.get('/v1/trackers')).body.requested).toEqual([name]);
  });
});
