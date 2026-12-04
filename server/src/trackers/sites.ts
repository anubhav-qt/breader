import type { ListStatus, Tracker } from '@breader/shared';
import { ANILIST_STATUS, MAL_STATUS } from '@breader/shared';
import { log } from '../log.ts';
import { USER_AGENT } from '../manga/mangadex.ts';
import { Pace } from '../manga/pace.ts';

/*
 * AniList (docs.anilist.co) and MyAnimeList (myanimelist.net/apiconfig/references) as a reader's
 * login sees them: swapping a login's code for tokens, the user's name, and a series on their list,
 * read and written. AniList's token lasts a year and can't be renewed; MyAnimeList's an hour, renewed
 * with a refresh token that lasts a month.
 */

/** A login's tokens. */
export interface Tokens {
  access: string;
  /** MyAnimeList's, to renew the access token; null on AniList. */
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
  constructor(tracker: Tracker) {
    super(`${tracker} no longer takes the login`);
  }
}

/** The site is busy or away just now: try again later. */
export class SiteAway extends Error {
  constructor(tracker: Tracker, why: string) {
    super(`${tracker}: ${why}`);
  }
}

/** The site has no series by that id. */
export class NoSuchSeries extends Error {
  constructor(tracker: Tracker, id: number) {
    super(`${tracker} has no series ${id}`);
  }
}

export interface Site {
  tracker: Tracker;
  /** Its client id, for the login page. */
  clientId: string;
  /** Swaps a login's code for tokens. verifier: MyAnimeList's PKCE verifier. */
  exchange(code: string, redirect: string, verifier?: string): Promise<Tokens>;
  /** New tokens from a refresh token; null where the site has none (AniList). */
  renew(refresh: string): Promise<Tokens | null>;
  /** The user's name on the site. */
  viewer(access: string): Promise<string>;
  spot(access: string, id: number): Promise<Spot>;
  save(access: string, id: number, progress: number, status: ListStatus, rereading: boolean): Promise<void>;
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
async function send(tracker: Tracker, fetchFn: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchFn(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) });
  } catch (err) {
    log.warn({ err, tracker }, 'a list site didn’t answer');
    throw new SiteAway(tracker, 'no answer');
  }
}

async function paced(tracker: Tracker, pace: Pace): Promise<void> {
  try {
    await pace.take();
  } catch {
    throw new SiteAway(tracker, 'too many calls');
  }
}

/** A time from now, in seconds, as a date; null when it isn't a number. */
function after(seconds: unknown): Date | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date(Date.now() + seconds * 1000);
}

/** A token answer, or SiteAway when it holds none. */
function tokensOf(tracker: Tracker, body: unknown): Tokens {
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
  const pace = new Pace(count, per, 30_000);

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
      throw new SiteAway('anilist', 'too many calls');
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
  const pace = new Pace(count, per, 30_000);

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
      throw new SiteAway('mal', 'too many calls');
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
