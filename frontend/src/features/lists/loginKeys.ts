import type { SyncTracker } from '@breader/shared/trackers';

/*
 * Where a site's login is kept in this tab between leaving for it and coming back: apart from
 * trackers.ts, so the /anilist, /mal and /mangabaka pages (loginBack.ts) load nothing more.
 */

/** The login asked for. */
export const ASKED = 'breader.trackers.asked.v1';
/** The site's answer, from /anilist, /mal or /mangabaka, for the app to finish. */
export const BACK = 'breader.trackers.back.v1';

export interface Back {
  tracker: SyncTracker;
  code: string | null;
  state: string | null;
}
