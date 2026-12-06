import { z } from 'zod';
import type { ListStatus } from './manga.ts';

/*
 * AniList, MyAnimeList and MangaBaka connected to a reader's library (server trackers/), to keep
 * their lists where the reader is: Settings, Connect Trackers. A connection is the site's own login;
 * its tokens stay on the server, sealed. The switches ride in the library's synced settings
 * (`trackers`). A reader asks for another tracker by name (`TrackerAsk`).
 */

/** The sites a library connects to: the two an import reads lists from, and MangaBaka. */
export const SYNC_TRACKERS = ['anilist', 'mal', 'mangabaka'] as const;
export type SyncTracker = (typeof SYNC_TRACKERS)[number];
export const SyncTrackerName = z.enum(SYNC_TRACKERS);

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
  tracker: SyncTracker;
  /** The user name on the site. */
  user: string;
  /** The site no longer takes the login (it ran out or was taken back): Connect again. */
  broken: boolean;
}

export interface TrackersAnswer {
  links: TrackerLinkView[];
  /** Each site's client id for its login page; null where this server can't connect to it. */
  clients: Record<SyncTracker, string | null>;
  /** Sync now was asked and the sync hasn't caught every series up yet. */
  asked: boolean;
  /** Trackers this library asked for and the owner hasn't marked done, as typed. */
  requested: string[];
}

/** Where a site sends the reader back after its login: the app's own page, /anilist, /mal or /mangabaka. */
export const trackerReturnPath = (tracker: SyncTracker) => `/${tracker}`;

export const TrackerConnect = z.object({
  code: z.string().min(1).max(4000),
  /** The address the login was asked with, the same again: the site checks they match. */
  redirect: z.url().max(300),
  /** The PKCE verifier (MyAnimeList's plain, MangaBaka's S256), 43 to 128 characters. */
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
  /** Its MangaBaka id, when the list was MangaBaka's; left out by older apps, and elsewhere the sync looks it up. */
  mangabaka: z.number().int().positive().max(INT_MAX).nullable().optional(),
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

/** MangaBaka's. Its own considering reads as planning, rereading as reading. */
export const MANGABAKA_STATUS: Record<ListStatus, string> = {
  reading: 'reading',
  planning: 'plan_to_read',
  completed: 'completed',
  paused: 'paused',
  dropped: 'dropped',
};

/** The longest tracker name a reader asks for. */
export const MOST_TRACKER_NAME = 80;

/** A tracker asked for by name: its spaces made one, so the same name typed twice is one ask. */
export const TrackerAsk = z.object({
  name: z.string().transform((s) => s.trim().replace(/\s+/g, ' ')).pipe(z.string().min(1).max(MOST_TRACKER_NAME)),
});

/** The key an asked name is kept by: the same name in any case is one ask. */
export const trackerAskKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

/** Keys of the trackers offered already, as a reader might type them: never asked for. */
const OFFERED_KEYS = new Set(['anilist', 'mal', 'myanimelist', 'my anime list', 'mangabaka', 'manga baka']);

/** Whether a typed name is a tracker offered already. */
export const isOfferedTracker = (name: string) => OFFERED_KEYS.has(trackerAskKey(name));

/** A tracker readers asked for, as the admin page shows it. */
export interface TrackerAskRow {
  /** Its name, as the first library to ask typed it. */
  name: string;
  key: string;
  libraries: number;
  first: string;
  last: string;
}

export interface TrackerAsksAnswer {
  rows: TrackerAskRow[];
}

/** The owner marks some done: each is cleared for every library that asked. */
export const TrackerAsksDone = z.object({ keys: z.array(z.string().min(1).max(MOST_TRACKER_NAME)).min(1).max(500) });

/** The last page of a MangaBaka list asked for: the most MangaBaka gives. */
export const BAKA_LAST_PAGE = 10_000;

/**
 * Import list's MangaBaka list, a page at a time (from 1); with no page, the whole list at once, as
 * apps before 2026-12-06 ask.
 */
export const BakaListQuery = z.object({
  page: z
    .string()
    .regex(/^[1-9][0-9]*$/)
    .transform(Number)
    .pipe(z.number().max(BAKA_LAST_PAGE))
    .optional(),
});
