import { TRACKER_USER, type Tracker } from '@breader/shared/manga';
import type { TrackerLinkView, TrackersAnswer } from '@breader/shared/trackers';

/* What the lists' sheets say: Import list about a user name typed and at the end, each site's button, and what Not it asks. */

/** What a name typed so far says, before it's asked for: nothing while it's fine or empty. */
export function nameError(user: string): string | null {
  const name = user.trim();
  if (!name || TRACKER_USER.test(name)) return null;
  if (/[^A-Za-z0-9_-]/.test(name)) return 'A user name has only letters, numbers, _ and -.';
  if (name.length > 20) return 'Too long for a user name.';
  // One letter so far: Import waits for more.
  return null;
}

/** What's left to say at the end: series to check, and those no site has. Nothing when it all went in. */
export function endWords(unsure: number, missing: number): string | null {
  const parts: string[] = [];
  if (unsure > 0) parts.push(`${unsure} to check`);
  if (missing > 0) parts.push(`${missing} not found`);
  if (parts.length === 0) return null;
  return parts.join(' · ');
}

/** The most a count is kept room for. */
const ROOM_COUNT = 999;

/** A count as wide as it may grow, or none. */
function widest(count: number): number {
  if (count > 0) return ROOM_COUNT;
  return 0;
}

/** The end words at their widest, so the message keeps its width as the counts grow. */
export function endRoom(unsure: number, missing: number): string | undefined {
  return endWords(widest(unsure), widest(missing)) ?? undefined;
}

/** Each site's name, as the sheet shows it. */
export const SITE_NAMES: Record<Tracker, string> = { anilist: 'AniList', mal: 'MyAnimeList' };

/** A site being connected or disconnected. */
export interface Busy {
  tracker: Tracker;
  act: 'connect' | 'drop';
}

/** What a site's one button does now, and what it's called. */
export function siteButton(tracker: Tracker, link: TrackerLinkView | undefined, busy: Busy | null): { label: string; joined: boolean } {
  const name = SITE_NAMES[tracker];
  // A link the site took back looks unlinked, and its button drops it, so the next connects afresh.
  const joined = link !== undefined && !link.broken;
  let label = `Connect ${name}`;
  if (link !== undefined) label = `Disconnect ${name}`;
  if (busy?.tracker === tracker) {
    if (busy.act === 'connect') label = `Connecting ${name}…`;
    else label = `Disconnecting ${name}…`;
  }
  return { label, joined };
}

/**
 * The links the switches are for: working ones, on a site this server can connect to. Where it
 * can't, the site isn't shown, so its link isn't either and the sheet is Import list alone.
 */
export function workingLinks(answer: TrackersAnswer | null): TrackerLinkView[] {
  if (answer === null) return [];
  const working = [];
  for (const link of answer.links) {
    if (link.broken) continue;
    if (!answer.clients[link.tracker]) continue;
    working.push(link);
  }
  return working;
}

/** The longest search the server takes. */
export const MOST_ASKED = 200;

/** What a list's title is looked for by: its first MOST_ASKED characters. */
export const askedOf = (title: string) => title.trim().slice(0, MOST_ASKED);
