import { z } from 'zod';
import type { ListStatus, Tracker } from './manga.ts';

/*
 * AniList and MyAnimeList connected to a reader's library (server trackers/), to keep their lists
 * where the reader is: Settings, AniList and MAL. A connection is the site's own login; its tokens
 * stay on the server, sealed. The switches ride in the library's synced settings (`trackers`).
 */

/** The switches in Connect and sync, kept in the library's settings under `trackers`. */
export interface TrackerPrefs {
  /** Keeps connected lists in step; the rest do nothing while it's off. */
  sync: boolean;
  /** After every chapter; off, only on Sync now. */
  auto: boolean;
  /** Every series in My manga, added to the list when it's missing; off, only the ones on it. */
  all: boolean;
  /** 18+ series too. */
  adult: boolean;
}

export const TRACKER_PREFS: TrackerPrefs = { sync: false, auto: true, all: true, adult: false };

/** The switches as a library's settings keep them, any missing or odd one at its default. */
export function trackerPrefsOf(prefs: Record<string, unknown> | null | undefined): TrackerPrefs {
  const kept = prefs?.trackers;
  const out = { ...TRACKER_PREFS };
  if (!kept || typeof kept !== 'object') return out;
  for (const key of Object.keys(out) as (keyof TrackerPrefs)[]) {
    const value = (kept as Record<string, unknown>)[key];
    if (typeof value === 'boolean') out[key] = value;
  }
  return out;
}

/** The switches with one changed: Sync turned on turns Auto Sync on with it, which the reader may turn off after. */
export function withSwitch(prefs: TrackerPrefs, key: keyof TrackerPrefs, on: boolean): TrackerPrefs {
  const out = { ...prefs, [key]: on };
  if (key === 'sync' && on) out.auto = true;
  return out;
}

/** A connected site, as the app shows it. */
export interface TrackerLinkView {
  tracker: Tracker;
  /** The user name on the site. */
  user: string;
  /** The site no longer takes the login (it ran out or was taken back): Connect again. */
  broken: boolean;
}

export interface TrackersAnswer {
  links: TrackerLinkView[];
  /** Each site's client id for its login page; null where this server can't connect to it. */
  clients: Record<Tracker, string | null>;
  /** Sync now was asked and the sync hasn't caught every series up yet. */
  asked: boolean;
}

/** Where a site sends the reader back after its login: the app's own page, /anilist or /mal. */
export const trackerReturnPath = (tracker: Tracker) => `/${tracker}`;

export const TrackerConnect = z.object({
  code: z.string().min(1).max(4000),
  /** The address the login was asked with, the same again: the site checks they match. */
  redirect: z.url().max(300),
  /** MyAnimeList's PKCE verifier (plain), 43 to 128 characters. */
  verifier: z.string().min(43).max(128).regex(/^[A-Za-z0-9\-._~]+$/).optional(),
});
export type TrackerConnect = z.infer<typeof TrackerConnect>;

/** A series' ids on the lists, as an import found them. */
/** The largest id Postgres's int column keeps. */
const INT_MAX = 2_147_483_647;

export const TrackerSeries = z.object({
  bookId: z.string().min(1).max(100),
  anilist: z.number().int().positive().max(INT_MAX).nullable(),
  mal: z.number().int().positive().max(INT_MAX).nullable(),
  /** Found by the list's own link; false: by its name alone, and waits for the reader's check. */
  sure: z.boolean(),
  /** Its title on the list, to check it by. */
  listed: z.string().max(500),
});
export type TrackerSeries = z.infer<typeof TrackerSeries>;

/** Series sent at once. */
export const MOST_TRACKER_SERIES = 500;

export const TrackerSeriesSave = z.object({ series: z.array(TrackerSeries).min(1).max(MOST_TRACKER_SERIES) });

/**
 * A series the reader checked: right after all (keep), or not: discarded, or another picked in its
 * place (to), which takes its ids, sure.
 */
export const TrackerChecked = z.object({ bookId: z.string().min(1).max(100), keep: z.boolean(), to: z.string().min(1).max(100).optional() });

/** The series waiting for the reader's check. */
export interface TrackerUnsure {
  series: { bookId: string; listed: string }[];
}

/** AniList's names for where a series is on a list, by Breader's. */
export const ANILIST_STATUS: Record<ListStatus, string> = {
  reading: 'CURRENT',
  planning: 'PLANNING',
  completed: 'COMPLETED',
  paused: 'PAUSED',
  dropped: 'DROPPED',
};

/** MyAnimeList's. */
export const MAL_STATUS: Record<ListStatus, string> = {
  reading: 'reading',
  planning: 'plan_to_read',
  completed: 'completed',
  paused: 'on_hold',
  dropped: 'dropped',
};
