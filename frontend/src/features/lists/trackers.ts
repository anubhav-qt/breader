import { useEffect, useState } from 'react';
import {
  trackerPrefsOf,
  trackerReturnPath,
  withSwitch,
  type TrackerLinkView,
  type TrackerPrefs,
  type TrackersAnswer,
  type TrackerUnsure,
} from '@breader/shared/trackers';
import type { Tracker } from '@breader/shared/manga';
import { api } from '../../lib/api';
import { signedIn } from '../../data/sync';
import { readSetting, writeSetting } from '../reader/settings';
import { ASKED, BACK, type Back } from './loginKeys';

/*
 * AniList and MyAnimeList connected in Settings (ConnectSync.tsx): the server keeps each login and
 * sends the reader's chapters to it (server trackers/). Connect is the site's own login in this tab:
 * it comes back at /anilist or /mal (loginBack.ts), which hands the code to the app here. The
 * switches ride in the synced reader settings, so every browser has the same.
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

export const disconnect = (tracker: Tracker) => signedIn(() => api.del<{ ok: true }>(`/v1/trackers/${tracker}`));

export const syncNow = () => signedIn(() => api.post<{ ok: true }>('/v1/trackers/sync-now'));

/** Those an import found by name alone, still waiting for a check. */
export const unsureSeries = () => signedIn(() => api.get<TrackerUnsure>('/v1/trackers/unsure'));

interface Asked {
  tracker: Tracker;
  state: string;
  /** MyAnimeList's PKCE verifier (plain). */
  verifier: string;
}

/** A random string of URL-safe characters: 48 bytes, 64 characters. */
function randomWord(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(48));
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Where a site sends the reader back: this app's own page for it. */
export const returnTo = (tracker: Tracker) => `${location.origin}${trackerReturnPath(tracker)}`;

/** The site's login page, for this server's app on it. */
export function loginUrl(tracker: Tracker, clientId: string, asked: Asked): string {
  if (tracker === 'anilist') {
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: returnTo(tracker), response_type: 'code', state: asked.state });
    return `https://anilist.co/api/v2/oauth/authorize?${q}`;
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

/** Goes to the site's login in this tab. */
export function startLogin(tracker: Tracker, clientId: string) {
  const asked: Asked = { tracker, state: randomWord(), verifier: randomWord() };
  sessionStorage.setItem(ASKED, JSON.stringify(asked));
  location.assign(loginUrl(tracker, clientId, asked));
}

/** Whether a site just sent the reader back, still to finish: the sheet opens for it. */
export const hasBack = () => sessionStorage.getItem(BACK) !== null;

function readJson<T>(key: string): T | null {
  const raw = sessionStorage.getItem(key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** What the server needs to finish a login. */
export interface Finish {
  tracker: Tracker;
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

/** Sends the login's code to the server, which keeps the site's tokens. */
export function finishLogin(f: Finish): Promise<TrackerLinkView> {
  let verifier: string | undefined;
  if (f.tracker === 'mal') verifier = f.verifier;
  const body = { code: f.code, redirect: returnTo(f.tracker), verifier };
  return signedIn(() => api.post<TrackerLinkView>(`/v1/trackers/${f.tracker}/connect`, body));
}
