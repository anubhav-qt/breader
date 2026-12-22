import type { ListStatus, SyncTracker } from '@breader/shared';
import { ANILIST_STATUS, BAKA_LAST_PAGE, MANGABAKA_STATUS, MAL_STATUS } from '@breader/shared';
import { log } from '../log.ts';
import { USER_AGENT } from '../manga/mangadex.ts';
import { Pace } from '../manga/pace.ts';

/*
 * AniList (docs.anilist.co), MyAnimeList (myanimelist.net/apiconfig/references) and MangaBaka
 * (mangabaka.org/developers) as a reader's login sees them: swapping a login's code for tokens, the
 * user's name, and a series on their list, read and written. AniList's token lasts a year and can't
 * be renewed; MyAnimeList's an hour, renewed with a refresh token that lasts a month; MangaBaka's a
 * week, renewed with a refresh token that works once.
 */

/** A login's tokens. */
export interface Tokens {
  access: string;
  /** MyAnimeList's or MangaBaka's, to renew the access token; null on AniList. */
  refresh: string | null;
  /** When the access token runs out; null when the site doesn't say. */
  expiresAt: Date | null;
}

/** A series on the user's list. rereading: AniList's or MyAnimeList's own rereading. */
export interface Entry {
  progress: number;
  status: ListStatus;
  rereading: boolean;
}

/** A series as the user's list sees it: their entry (null when it's not on their list), and its chapters when the site knows them. */
export interface Spot {
  entry: Entry | null;
  of: number | null;
}

/** The site no longer takes the token: it ran out, or the user took it back. */
export class TokenGone extends Error {
  constructor(tracker: SyncTracker) {
    super(`${tracker} no longer takes the login`);
  }
}

/** The site is busy or away just now: try again later. */
export class SiteAway extends Error {
  constructor(tracker: SyncTracker, why: string) {
    super(`${tracker}: ${why}`);
  }
}

/** Too many calls just now, the site says or Breader's own pace does: nothing to do with what was asked. */
export class SiteBusy extends SiteAway {
  constructor(tracker: SyncTracker) {
    super(tracker, 'too many calls');
  }
}

/** The site has no series by that id. */
export class NoSuchSeries extends Error {
  constructor(tracker: SyncTracker, id: number) {
    super(`${tracker} has no series ${id}`);
  }
}

/** The site won't let this login read or write that one series (MangaBaka's 403 on it); the login itself still works. */
export class SeriesRefused extends Error {
  constructor(tracker: SyncTracker, id: number) {
    super(`${tracker} refused series ${id}`);
  }
}

export interface Site {
  tracker: SyncTracker;
  /** Its client id, for the login page. */
  clientId: string;
  /** Swaps a login's code for tokens. verifier: MyAnimeList's or MangaBaka's PKCE verifier. */
  exchange(code: string, redirect: string, verifier?: string): Promise<Tokens>;
  /** New tokens from a refresh token; null where the site has none (AniList). */
  renew(refresh: string): Promise<Tokens | null>;
  /** The user's name on the site. */
  viewer(access: string): Promise<string>;
  spot(access: string, id: number): Promise<Spot>;
  save(access: string, id: number, progress: number, status: ListStatus, rereading: boolean): Promise<void>;
  /** Ends a login on the site as the reader disconnects, where the site asks for it (MangaBaka). */
  revoke?(refresh: string): Promise<void>;
}

/** AniList's own site, which also knows a series' MyAnimeList id, asked with no login. */
export interface AniListSite extends Site {
  /** A series' MyAnimeList id by its AniList id; null when AniList knows none. */
  malIdOf(id: number): Promise<number | null>;
}

export interface SiteOptions {
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
  /** Calls a window. Tests go faster. */
  pace?: [number, number];
}

const MINUTE = 60_000;
const TIMEOUT = 15_000;

/** Turns a call's failure to answer into SiteAway. */
async function send(tracker: SyncTracker, fetchFn: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchFn(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) });
  } catch (err) {
    log.warn({ err, tracker }, 'a list site didn’t answer');
    throw new SiteAway(tracker, 'no answer');
  }
}

async function paced(tracker: SyncTracker, pace: Pace): Promise<void> {
  try {
    await pace.take();
  } catch {
    throw new SiteBusy(tracker);
  }
}

/** A time from now, in seconds, as a date; null when it isn't a number. */
function after(seconds: unknown): Date | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date(Date.now() + seconds * 1000);
}

/** A token answer, or SiteAway when it holds none. */
function tokensOf(tracker: SyncTracker, body: unknown): Tokens {
  const b = (body ?? {}) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown };
  if (typeof b.access_token !== 'string' || b.access_token === '') throw new SiteAway(tracker, 'no token in the answer');
  let refresh: string | null = null;
  if (typeof b.refresh_token === 'string' && b.refresh_token !== '') refresh = b.refresh_token;
  return { access: b.access_token, refresh, expiresAt: after(b.expires_in) };
}

/** Breader's name for a site's status; null for one Breader doesn't know. */
function statusFrom(names: Record<ListStatus, string>, raw: string | null | undefined): ListStatus | null {
  for (const status of Object.keys(names) as ListStatus[]) {
    if (names[status] === raw) return status;
  }
  return null;
}

const ANILIST_API = 'https://graphql.anilist.co';
const ANILIST_TOKEN = 'https://anilist.co/api/v2/oauth/token';

const VIEWER = 'query { Viewer { name } }';
const SPOT = `query ($id: Int) {
  Media(id: $id, type: MANGA) { chapters mediaListEntry { status progress } }
}`;
const MAL_ID = 'query ($id: Int) { Media(id: $id, type: MANGA) { idMal } }';
const SAVE = `mutation ($id: Int, $progress: Int, $status: MediaListStatus) {
  SaveMediaListEntry(mediaId: $id, progress: $progress, status: $status) { id }
}`;

export function makeAniListSite(opts: SiteOptions): AniListSite {
  const fetchFn = opts.fetch ?? fetch;
  const [count, per] = opts.pace ?? [20, MINUTE];
  const pace = new Pace(count, per, 30_000, { name: 'tracker:anilist' });

  /** A call as the user, or with no login when access is null. */
  async function call<T>(access: string | null, query: string, variables: Record<string, unknown>, id?: number): Promise<T> {
    await paced('anilist', pace);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': USER_AGENT,
    };
    if (access !== null) headers.authorization = `Bearer ${access}`;
    const res = await send('anilist', fetchFn, ANILIST_API, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query, variables }),
    });
    if (res.status === 401) throw new TokenGone('anilist');
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after')) * 1000;
      let until = 30_000;
      if (wait > 0) until = Math.min(MINUTE, wait);
      pace.hold(Date.now() + until);
      throw new SiteBusy('anilist');
    }
    const body = (await res.json().catch(() => null)) as { data?: T; errors?: Array<{ status?: number; message?: string }> } | null;
    const errors = body?.errors ?? [];
    if (errors.some((e) => e.status === 401 || /invalid token/i.test(e.message ?? ''))) throw new TokenGone('anilist');
    if (id !== undefined && (res.status === 404 || errors.some((e) => e.status === 404))) throw new NoSuchSeries('anilist', id);
    if (!res.ok || !body?.data) throw new SiteAway('anilist', `answered ${res.status}`);
    return body.data;
  }

  return {
    tracker: 'anilist',
    clientId: opts.clientId,

    async exchange(code, redirect) {
      await paced('anilist', pace);
      const res = await send('anilist', fetchFn, ANILIST_TOKEN, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': USER_AGENT },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          client_id: opts.clientId,
          client_secret: opts.clientSecret,
          redirect_uri: redirect,
          code,
        }),
      });
      if (res.status === 400 || res.status === 401) throw new TokenGone('anilist');
      if (!res.ok) throw new SiteAway('anilist', `token answered ${res.status}`);
      // AniList's token is a year long, but its answer may not say so.
      const tokens = tokensOf('anilist', await res.json().catch(() => null));
      if (tokens.expiresAt === null) tokens.expiresAt = new Date(Date.now() + 365 * 86_400_000);
      return tokens;
    },

    async renew() {
      return null;
    },

    async viewer(access) {
      const data = await call<{ Viewer?: { name?: string } | null }>(access, VIEWER, {});
      const name = data.Viewer?.name;
      if (!name) throw new SiteAway('anilist', 'no user name');
      return name;
    },

    async spot(access, id) {
      type Raw = { Media?: { chapters?: number | null; mediaListEntry?: { status?: string; progress?: number } | null } | null };
      const data = await call<Raw>(access, SPOT, { id }, id);
      if (!data.Media) throw new NoSuchSeries('anilist', id);
      let of: number | null = null;
      if (typeof data.Media.chapters === 'number' && data.Media.chapters > 0) of = data.Media.chapters;
      const raw = data.Media.mediaListEntry;
      if (!raw) return { entry: null, of };
      const rereading = raw.status === 'REPEATING';
      let status = statusFrom(ANILIST_STATUS, raw.status);
      if (rereading) status = 'reading';
      if (status === null) status = 'reading';
      return { entry: { progress: Math.max(0, raw.progress ?? 0), status, rereading }, of };
    },

    async malIdOf(id) {
      const data = await call<{ Media?: { idMal?: number | null } | null }>(null, MAL_ID, { id }, id);
      const mal = data.Media?.idMal;
      if (typeof mal === 'number' && mal > 0) return mal;
      return null;
    },

    async save(access, id, progress, status, rereading) {
      let raw = ANILIST_STATUS[status];
      if (rereading && status === 'reading') raw = 'REPEATING';
      await call(access, SAVE, { id, progress, status: raw }, id);
    },
  };
}

const MAL_API = 'https://api.myanimelist.net/v2';
const MAL_TOKEN = 'https://myanimelist.net/v1/oauth2/token';

export function makeMalSite(opts: SiteOptions): Site {
  const fetchFn = opts.fetch ?? fetch;
  const [count, per] = opts.pace ?? [30, MINUTE];
  const pace = new Pace(count, per, 30_000, { name: 'tracker:mal' });

  async function token(form: Record<string, string>): Promise<Tokens> {
    await paced('mal', pace);
    const body = new URLSearchParams({ client_id: opts.clientId, client_secret: opts.clientSecret, ...form });
    const res = await send('mal', fetchFn, MAL_TOKEN, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'user-agent': USER_AGENT },
      body: body.toString(),
    });
    if (res.status === 400 || res.status === 401) throw new TokenGone('mal');
    if (!res.ok) throw new SiteAway('mal', `token answered ${res.status}`);
    return tokensOf('mal', await res.json().catch(() => null));
  }

  async function call(access: string, path: string, init: RequestInit = {}, id?: number): Promise<unknown> {
    await paced('mal', pace);
    const res = await send('mal', fetchFn, `${MAL_API}${path}`, {
      ...init,
      headers: { ...(init.headers ?? {}), authorization: `Bearer ${access}`, accept: 'application/json', 'user-agent': USER_AGENT },
    });
    if (res.status === 401) throw new TokenGone('mal');
    if (id !== undefined && res.status === 404) throw new NoSuchSeries('mal', id);
    if (res.status === 429) {
      pace.hold(Date.now() + 30_000);
      throw new SiteBusy('mal');
    }
    if (!res.ok) throw new SiteAway('mal', `answered ${res.status}`);
    return res.json().catch(() => null);
  }

  return {
    tracker: 'mal',
    clientId: opts.clientId,

    async exchange(code, redirect, verifier) {
      if (!verifier) throw new TokenGone('mal');
      return token({ grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier });
    },

    async renew(refresh) {
      return token({ grant_type: 'refresh_token', refresh_token: refresh });
    },

    async viewer(access) {
      const body = (await call(access, '/users/@me')) as { name?: string } | null;
      if (!body?.name) throw new SiteAway('mal', 'no user name');
      return body.name;
    },

    async spot(access, id) {
      type Raw = { num_chapters?: number; my_list_status?: { status?: string; num_chapters_read?: number; is_rereading?: boolean } | null };
      const body = (await call(access, `/manga/${id}?fields=num_chapters,my_list_status`, {}, id)) as Raw | null;
      let of: number | null = null;
      if (typeof body?.num_chapters === 'number' && body.num_chapters > 0) of = body.num_chapters;
      const raw = body?.my_list_status;
      if (!raw?.status) return { entry: null, of };
      let status = statusFrom(MAL_STATUS, raw.status);
      if (status === null) status = 'reading';
      const rereading = raw.is_rereading === true;
      return { entry: { progress: Math.max(0, raw.num_chapters_read ?? 0), status, rereading }, of };
    },

    async save(access, id, progress, status, rereading) {
      // Always said, so a reread finished here stops being one on the list.
      const form = new URLSearchParams({ status: MAL_STATUS[status], num_chapters_read: String(progress), is_rereading: String(rereading) });
      await call(access, `/manga/${id}/my_list_status`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      }, id);
    },
  };
}

const MANGABAKA_API = 'https://api.mangabaka.org';
const MANGABAKA_TOKEN = 'https://mangabaka.org/auth/oauth2/token';
const MANGABAKA_REVOKE = 'https://mangabaka.org/auth/oauth2/revoke';

/** A series on the user's MangaBaka list, as an import brings it in, with its ids on AniList and MyAnimeList to find it by. */
export interface BakaListed {
  /** MangaBaka's id; a merged series' new one. */
  id: number;
  title: string;
  status: ListStatus;
  /** Chapters read. */
  chapters: number;
  /** Chapters the series has, when MangaBaka knows. */
  of: number | null;
  /** When the user last saved it, in ms; null when MangaBaka doesn't say. */
  at: number | null;
  anilist: number | null;
  mal: number | null;
}

/** MangaBaka's site, which also finds its own series by an AniList or MyAnimeList id, with no login. */
export interface MangaBakaSite extends Site {
  /** Its series id by AniList's id, else MyAnimeList's; null when it knows neither. */
  idOf(anilist: number | null, mal: number | null): Promise<number | null>;
  /** A page of the user's list (from 1), novels left out, and the next page's number; null after the last. */
  listPage(access: string, page: number): Promise<BakaPage>;
}

/** A page of a MangaBaka list. */
export interface BakaPage {
  listed: BakaListed[];
  next: number | null;
}

/** Series asked for at once: the most MangaBaka gives a page. */
const BAKA_PAGE = 100;

type RawBakaTitle = { title?: unknown; is_primary?: unknown };
type RawBakaSeries = {
  id?: unknown;
  state?: unknown;
  merged_with?: unknown;
  type?: unknown;
  total_chapters?: unknown;
  titles?: RawBakaTitle[] | null;
  source?: { anilist?: { id?: unknown } | null; my_anime_list?: { id?: unknown } | null } | null;
};
type RawBakaItem = { entry?: { state?: string; progress_chapter?: unknown; updated_at?: unknown } | null; series?: RawBakaSeries | null };

/** A whole number above 0, else null. */
function idFrom(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) return null;
  return raw;
}

/** The series' name: its primary title, else its first. */
function bakaTitle(titles: RawBakaTitle[] | null | undefined): string | null {
  if (!Array.isArray(titles)) return null;
  const named = titles.filter((t) => typeof t.title === 'string' && t.title.trim() !== '');
  const primary = named.find((t) => t.is_primary === true);
  const pick = primary ?? named[0];
  if (!pick) return null;
  return (pick.title as string).trim();
}

/** A time MangaBaka writes, in ms; null when it's missing or not a time. */
function bakaTime(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) return null;
  return ms;
}

/** One series of a list page, or null when it's a novel, deleted or not a series at all. */
function bakaListed(item: RawBakaItem): BakaListed | null {
  const series = item.series;
  const state = item.entry?.state;
  if (!series || !state) return null;
  if (series.type === 'novel' || series.state === 'deleted') return null;
  let id = idFrom(series.id);
  if (series.state === 'merged') id = idFrom(series.merged_with);
  const title = bakaTitle(series.titles);
  if (id === null || title === null) return null;
  let chapters = 0;
  const read = item.entry?.progress_chapter;
  if (typeof read === 'number' && read > 0) chapters = Math.floor(read);
  return {
    id,
    title,
    status: bakaStatus(state),
    chapters,
    of: bakaChapters(series.total_chapters),
    at: bakaTime(item.entry?.updated_at),
    anilist: idFrom(series.source?.anilist?.id),
    mal: idFrom(series.source?.my_anime_list?.id),
  };
}

/** A page of the user's list: its series, and whether there's another page. */
export function bakaPageOf(body: unknown): { listed: BakaListed[]; more: boolean } {
  const page = body as { data?: RawBakaItem[]; pagination?: { next?: unknown } } | null;
  const listed: BakaListed[] = [];
  const items = page?.data;
  if (!Array.isArray(items)) return { listed, more: false };
  for (const item of items) {
    const one = bakaListed(item);
    if (one !== null) listed.push(one);
  }
  const more = items.length > 0 && typeof page?.pagination?.next === 'string';
  return { listed, more };
}

/** Breader's status for one of MangaBaka's states; considering is planning, rereading is reading. */
function bakaStatus(raw: string | undefined): ListStatus {
  if (raw === 'considering') return 'planning';
  if (raw === 'rereading') return 'reading';
  const status = statusFrom(MANGABAKA_STATUS, raw);
  if (status === null) return 'reading';
  return status;
}

/** A series' chapter count as MangaBaka gives it (a string, or null); null when it's not a whole number above 0. */
export function bakaChapters(raw: unknown): number | null {
  const n = Number(raw);
  if (raw === null || raw === undefined || raw === '' || !Number.isInteger(n) || n <= 0) return null;
  return n;
}

/** The first series a lookup by another site's id found that's still MangaBaka's own (not merged or deleted). */
function activeId(body: unknown): number | null {
  const list = (body as { data?: { series?: Array<{ id?: unknown; state?: unknown }> } } | null)?.data?.series;
  if (!Array.isArray(list)) return null;
  for (const series of list) {
    if (series.state !== undefined && series.state !== 'active') continue;
    if (typeof series.id === 'number' && series.id > 0) return series.id;
  }
  return null;
}

/** What a MangaBaka call gives for a 404, told apart from an answer with no body. */
const MISSING = Symbol('missing');

export function makeMangaBakaSite(opts: SiteOptions): MangaBakaSite {
  const fetchFn = opts.fetch ?? fetch;
  // MangaBaka allows 180 calls a minute from one address, every reader's together: a third of it.
  const [count, per] = opts.pace ?? [60, MINUTE];
  const pace = new Pace(count, per, 30_000, { name: 'tracker:mangabaka' });

  /** A form posted to MangaBaka's login server with the app's id and secret. */
  async function post(url: string, form: Record<string, string>): Promise<Response> {
    await paced('mangabaka', pace);
    const body = new URLSearchParams({ client_id: opts.clientId, client_secret: opts.clientSecret, ...form });
    return send('mangabaka', fetchFn, url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'user-agent': USER_AGENT },
      body: body.toString(),
    });
  }

  async function token(form: Record<string, string>): Promise<Tokens> {
    const res = await post(MANGABAKA_TOKEN, form);
    if (res.status === 400 || res.status === 401) throw new TokenGone('mangabaka');
    if (!res.ok) throw new SiteAway('mangabaka', `token answered ${res.status}`);
    return tokensOf('mangabaka', await res.json().catch(() => null));
  }

  /**
   * A call to the API, as the user or with no login when access is null. MISSING when it answered
   * 404: the caller says what that means. Any other 2xx is its body, null when it has none (a 204).
   * refused: what its 403 means, MangaBaka's "authenticated, but not allowed to do this".
   */
  async function call(access: string | null, path: string, refused: () => Error, init: RequestInit = {}): Promise<unknown> {
    await paced('mangabaka', pace);
    const headers: Record<string, string> = { accept: 'application/json', 'user-agent': USER_AGENT };
    if (access !== null) headers.authorization = `Bearer ${access}`;
    const res = await send('mangabaka', fetchFn, `${MANGABAKA_API}${path}`, {
      ...init,
      headers: { ...(init.headers ?? {}), ...headers },
    });
    if (res.status === 401) throw new TokenGone('mangabaka');
    if (res.status === 403) throw refused();
    if (res.status === 404) return MISSING;
    if (res.status === 429) {
      let until = 10_000;
      const wait = Number(res.headers.get('retry-after')) * 1000;
      if (wait > 0) until = Math.min(MINUTE, wait);
      pace.hold(Date.now() + until);
      throw new SiteBusy('mangabaka');
    }
    if (!res.ok) throw new SiteAway('mangabaka', `answered ${res.status}`);
    return res.json().catch(() => null);
  }

  /** A 403 on the profile or the list: the login can't be used (a login without the list's scopes). */
  const lostLogin = () => new TokenGone('mangabaka');
  /** A 403 on one series: that series alone, the login still works. */
  const seriesRefused = (id: number) => () => new SeriesRefused('mangabaka', id);

  /** One lookup by another site's id; null when MangaBaka doesn't know it. */
  async function lookUp(site: 'anilist' | 'my-anime-list', id: number): Promise<number | null> {
    const refused = () => new SiteAway('mangabaka', 'lookup answered 403');
    const body = await call(null, `/v1/source/${site}/${id}`, refused);
    if (body === MISSING) return null;
    return activeId(body);
  }

  return {
    tracker: 'mangabaka',
    clientId: opts.clientId,

    async exchange(code, redirect, verifier) {
      if (!verifier) throw new TokenGone('mangabaka');
      return token({ grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier });
    },

    async renew(refresh) {
      return token({ grant_type: 'refresh_token', refresh_token: refresh });
    },

    // MangaBaka's docs ask apps to end a login the user disconnects (RFC 7009, its discovery document's revocation_endpoint).
    async revoke(refresh) {
      const res = await post(MANGABAKA_REVOKE, { token: refresh, token_type_hint: 'refresh_token' });
      if (!res.ok) throw new SiteAway('mangabaka', `revoke answered ${res.status}`);
    },

    // An account in MangaBaka's Anonymous mode has no user name or nickname, only its id.
    async viewer(access) {
      type Profile = { id?: string | null; preferred_username?: string | null; nickname?: string | null };
      const profile = ((await call(access, '/v1/my/profile', lostLogin)) as { data?: Profile } | null)?.data;
      if (profile?.preferred_username) return profile.preferred_username;
      if (profile?.nickname) return profile.nickname;
      if (!profile?.id) throw new SiteAway('mangabaka', 'no profile');
      return 'Anonymous';
    },

    async spot(access, id) {
      const series = await call(null, `/v1/series/${id}`, seriesRefused(id));
      if (series === MISSING) throw new NoSuchSeries('mangabaka', id);
      const of = bakaChapters((series as { data?: { total_chapters?: unknown } } | null)?.data?.total_chapters);
      type Raw = { data?: { state?: string; progress_chapter?: number | null } };
      const entry = await call(access, `/v1/my/library/${id}`, seriesRefused(id));
      if (entry === MISSING) return { entry: null, of };
      const raw = entry as Raw | null;
      if (!raw?.data?.state) return { entry: null, of };
      const rereading = raw.data.state === 'rereading';
      const progress = Math.max(0, raw.data.progress_chapter ?? 0);
      return { entry: { progress, status: bakaStatus(raw.data.state), rereading }, of };
    },

    async save(access, id, progress, status, rereading) {
      let state = MANGABAKA_STATUS[status];
      if (rereading && status === 'reading') state = 'rereading';
      const init: RequestInit = {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ state, progress_chapter: progress }),
      };
      // Not on the list yet (404): made, with the same.
      const changed = await call(access, `/v1/my/library/${id}`, seriesRefused(id), init);
      if (changed !== MISSING) return;
      const made = await call(access, `/v1/my/library/${id}`, seriesRefused(id), { ...init, method: 'POST' });
      if (made === MISSING) throw new NoSuchSeries('mangabaka', id);
    },

    // v2's list: v1's gives no series with each entry. Oldest added first, so a series added while
    // the list is read a page at a time goes on the last page and never moves the others.
    async listPage(access, page) {
      const body = await call(access, `/v2/my/library?limit=${BAKA_PAGE}&page=${page}&sort_by=created_at_asc`, lostLogin);
      const got = bakaPageOf(body);
      let next: number | null = null;
      if (got.more && page < BAKA_LAST_PAGE) next = page + 1;
      return { listed: got.listed, next };
    },

    async idOf(anilist, mal) {
      if (anilist !== null) {
        const found = await lookUp('anilist', anilist);
        if (found !== null) return found;
      }
      if (mal !== null) return lookUp('my-anime-list', mal);
      return null;
    },
  };
}

/** The sites this server connects to, each where it has its app's id and secret. */
export interface Sites {
  anilist?: Site;
  mal?: Site;
  mangabaka?: MangaBakaSite;
}
