import { useEffect, useState } from 'react';
import {
  trackerPrefsOf,
  trackerReturnPath,
  withSwitch,
  type SyncTracker,
  type TrackerLinkView,
  type TrackerPrefs,
  type TrackersAnswer,
  type TrackerUnsure,
} from '@breader/shared/trackers';
import type { TrackerList } from '@breader/shared/manga';
import { api } from '../../lib/api';
import { signedIn } from '../../data/sync';
import { readSetting, writeSetting } from '../reader/settings';
import type { ListLots } from './bringIn';
import { ASKED, BACK, type Back } from './loginKeys';
import { listInPages } from './pages';

/*
 * AniList, MyAnimeList and MangaBaka connected in Settings, Connect Trackers (ConnectSync.tsx): the
 * server keeps each login and sends the reader's chapters to it (server trackers/). Connect is the
 * site's own login in this tab: it comes back at /anilist, /mal or /mangabaka (loginBack.ts), which
 * hands the code to the app here. The switches ride in the synced reader settings, so every browser
 * has the same. Another tracker is asked for by name.
 */

const PREFS = 'trackers';

/** The switches as they are here. */
export function readTrackerPrefs(): TrackerPrefs {
  const saved = readSetting(PREFS);
  return trackerPrefsOf({ trackers: saved });
}

/** Changes one switch, here and on the reader's other browsers. */
export function setTrackerPref(key: keyof TrackerPrefs, on: boolean) {
  writeSetting(PREFS, withSwitch(readTrackerPrefs(), key, on));
}

/** The switches, following changes made here, in this device's other tabs and on the reader's other browsers. */
export function useTrackerPrefs(): TrackerPrefs {
  const [prefs, setPrefs] = useState(readTrackerPrefs);
  useEffect(() => {
    const changed = () => setPrefs(readTrackerPrefs());
    window.addEventListener('breader:settings', changed);
    window.addEventListener('storage', changed);
    return () => {
      window.removeEventListener('breader:settings', changed);
      window.removeEventListener('storage', changed);
    };
  }, []);
  return prefs;
}

/**
 * What the server says: the sites connected, and which this server connects to. Each call reopens
 * the session with the library's key if the cookie was lost (signedIn, data/sync.ts).
 */
export const trackersNow = () => signedIn(() => api.get<TrackersAnswer>('/v1/trackers'));

export const disconnect = (tracker: SyncTracker) => signedIn(() => api.del<{ ok: true }>(`/v1/trackers/${tracker}`));

export const syncNow = () => signedIn(() => api.post<{ ok: true }>('/v1/trackers/sync-now'));

/** Those an import found by name alone, still waiting for a check. */
export const unsureSeries = () => signedIn(() => api.get<TrackerUnsure>('/v1/trackers/unsure'));

/** A page (from 1) of the MangaBaka account's list linked here, and the next page's number. */
const readBakaPage = (page: number): Promise<TrackerList> =>
  signedIn(() => api.manga.get<TrackerList>(`/v1/trackers/mangabaka/list?page=${page}`, 60_000));

/**
 * The list of the MangaBaka account linked here, for Import list: MangaBaka has no list by user name.
 * Asked of a server with manga, as AniList's and MyAnimeList's lists are, a page at a time, so its
 * first series come in while the rest are read. Null when it has no manga.
 */
export const readBakaList = (): Promise<ListLots | null> => listInPages(readBakaPage);

/** Asks the owner for another tracker, by any name. */
export const askTracker = (name: string) => signedIn(() => api.post<{ ok: true }>('/v1/trackers/ask', { name }));

/** Where a login was started, to come back to: Settings' Connect Trackers, or Import list's Link. */
export type LoginFrom = 'settings' | 'import';

interface Asked {
  tracker: SyncTracker;
  state: string;
  /** The PKCE verifier: MyAnimeList takes it plain, MangaBaka its SHA-256 (S256). */
  verifier: string;
  /** Missing on a login started before Import list could link: Settings. */
  from?: LoginFrom;
}

/** A random string of URL-safe characters: 48 bytes, 64 characters. */
function randomWord(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(48));
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Where a site sends the reader back: this app's own page for it. */
export const returnTo = (tracker: SyncTracker) => `${location.origin}${trackerReturnPath(tracker)}`;

/** A PKCE verifier's S256 challenge: its SHA-256, URL-safe base64 with no padding. */
export async function challengeOf(verifier: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  let text = '';
  for (const b of hash) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** What MangaBaka's login asks the reader to let Breader do: know who they are, and read and write their list for good. */
export const MANGABAKA_SCOPES = 'openid profile library.read library.write offline_access';

/** The site's login page, for this server's app on it. */
export async function loginUrl(tracker: SyncTracker, clientId: string, asked: Asked): Promise<string> {
  if (tracker === 'anilist') {
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: returnTo(tracker), response_type: 'code', state: asked.state });
    return `https://anilist.co/api/v2/oauth/authorize?${q}`;
  }
  if (tracker === 'mangabaka') {
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: returnTo(tracker),
      scope: MANGABAKA_SCOPES,
      state: asked.state,
      code_challenge: await challengeOf(asked.verifier),
      code_challenge_method: 'S256',
    });
    return `https://mangabaka.org/auth/oauth2/authorize?${q}`;
  }
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: returnTo(tracker),
    code_challenge: asked.verifier,
    code_challenge_method: 'plain',
    state: asked.state,
  });
  return `https://myanimelist.net/v1/oauth2/authorize?${q}`;
}

/** Goes to the site's login in this tab; back from it, the app opens where it was started. */
export async function startLogin(tracker: SyncTracker, clientId: string, from: LoginFrom = 'settings') {
  const asked: Asked = { tracker, state: randomWord(), verifier: randomWord(), from };
  const url = await loginUrl(tracker, clientId, asked);
  sessionStorage.setItem(ASKED, JSON.stringify(asked));
  location.assign(url);
}

/** Whether a site just sent the reader back, still to finish. */
const hasBack = () => sessionStorage.getItem(BACK) !== null;

function readJson<T>(key: string): T | null {
  const raw = sessionStorage.getItem(key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** The site that just sent the reader back, still to finish, left there for takeBack; null when none did. */
export function backSite(): SyncTracker | null {
  const back = readJson<Back>(BACK);
  if (back === null) return null;
  return back.tracker;
}

/** Where a site just sent the reader back to, still to finish there; null when none did. */
export function backTo(): LoginFrom | null {
  if (!hasBack()) return null;
  const asked = readJson<Asked>(ASKED);
  if (asked?.from === 'import') return 'import';
  return 'settings';
}

/** What the server needs to finish a login. */
export interface Finish {
  tracker: SyncTracker;
  code: string;
  verifier: string;
}

/**
 * The login the site sent back: null when there's none, or it's not the one this tab asked for
 * (another tab's, or made up); refused when the reader turned it down on the site. It's gone once
 * taken, so the sheet opened again later never finishes it twice (ConnectSync.tsx keeps it).
 */
export function takeBack(): Finish | 'refused' | null {
  const back = readJson<Back>(BACK);
  const asked = readJson<Asked>(ASKED);
  sessionStorage.removeItem(BACK);
  sessionStorage.removeItem(ASKED);
  if (back === null || asked === null) return null;
  if (back.tracker !== asked.tracker || back.state !== asked.state) return null;
  if (!back.code) return 'refused';
  return { tracker: back.tracker, code: back.code, verifier: asked.verifier };
}

/**
 * How long the server is given to swap a login's code: the site is asked twice, 15 s each at most
 * (server trackers/sites.ts). A code works once, so a server only slow isn't given up for the next one.
 */
const SWAP_TIMEOUT = 35_000;

/** Sends the login's code to the server, which keeps the site's tokens. */
export function finishLogin(f: Finish): Promise<TrackerLinkView> {
  // AniList's login has no verifier.
  let verifier: string | undefined;
  if (f.tracker !== 'anilist') verifier = f.verifier;
  const body = { code: f.code, redirect: returnTo(f.tracker), verifier };
  return signedIn(() => api.post<TrackerLinkView>(`/v1/trackers/${f.tracker}/connect`, body, SWAP_TIMEOUT));
}
