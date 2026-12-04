import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ListStatus, Tracker } from '@breader/shared';
import { makeApp } from '../src/app.ts';
import { returnsHome } from '../src/routes/trackers.ts';
import { idIn, idsOf, sameName, type IdHands } from '../src/trackers/ids.ts';
import { keepLink } from '../src/trackers/links.ts';
import { chaptersRead, statusOf, writeFor } from '../src/trackers/plan.ts';
import { renewDue, runTrackers } from '../src/trackers/run.ts';
import { makeAniListSite, makeMalSite, NoSuchSeries, SiteAway, TokenGone, type Entry, type Site, type Tokens } from '../src/trackers/sites.ts';
import { book, browser, deps, env, primary, push } from './helpers.ts';

/*
 * AniList and MyAnimeList connected in Settings: the rules for what a list is sent, the two sites as
 * their APIs answer (shapes from docs.anilist.co and myanimelist.net/apiconfig/references), the
 * routes, and the run that keeps each list where the reader is.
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
    reply = answer({}, 429, { 'retry-after': '60' });
    await expect(site.spot('tok', 5)).rejects.toBeInstanceOf(SiteAway);
    // Held for the rest of the minute it asked: no call goes out meanwhile.
    const before = f.calls.length;
    await expect(site.spot('tok', 5)).rejects.toBeInstanceOf(SiteAway);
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
function fakeSite(tracker: Tracker) {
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
      if (tracker === 'mal') {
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

type Reader = ReturnType<typeof browser>;

/** A reader with a library, its manga app and its sites. */
async function reader() {
  const anilist = fakeSite('anilist');
  const mal = fakeSite('mal');
  const app = makeApp({ ...deps, trackerSites: { anilist, mal } });
  const b = browser(undefined, app);
  const libraryId = randomUUID();
  const { newLibraryKey } = await import('@breader/shared');
  const r = await b.post('/v1/libraries', { libraryId, key: newLibraryKey() });
  expect(r.status).toBe(201);
  return { b, libraryId, anilist, mal };
}

const redirect = (tracker: Tracker) => `${env.ALLOWED_ORIGINS[0]}/${tracker}`;
const series = (over = {}) => book({ source: 'remote', format: 'CBZ', url: `mangadex:${randomUUID()}:en`, words: 0, line: '', adult: false, ...over });

async function connect(b: Reader, tracker: Tracker, code: string) {
  let verifier: string | undefined;
  if (tracker === 'mal') verifier = 'v'.repeat(64);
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
    expect(r.body).toEqual({ links: [], clients: { anilist: 'anilist-client', mal: 'mal-client' }, asked: false });
    const none = browser(undefined, makeApp({ ...deps, trackerSites: {} }));
    const libraryId = randomUUID();
    const { newLibraryKey } = await import('@breader/shared');
    await none.post('/v1/libraries', { libraryId, key: newLibraryKey() });
    expect((await none.get('/v1/trackers')).body.clients).toEqual({ anilist: null, mal: null });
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

/** Runs the sync once over every library with these sites, finding no ids unless given hands. */
async function run(sites: { anilist: Site; mal: Site }, ids: IdHands | null = null, now = Date.now()) {
  const result = await runTrackers({ pool: primary.pool, pepper: env.KEY_PEPPER, sites, ids, now: () => now }, new AbortController().signal);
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
