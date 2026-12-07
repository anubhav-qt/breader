import type { ListEntry, ListStatus } from '@breader/shared';
import { ApiError } from '../lib/errors.ts';
import { log } from '../log.ts';
import { chaptersIn, noList } from './anilist.ts';
import { USER_AGENT } from './mangadex.ts';
import { Busy, Pace } from './pace.ts';

/*
 * MyAnimeList (myanimelist.net/apiconfig/references/api/v2): a reader's public manga list, read with
 * Breader's client id alone (MAL_CLIENT_ID), no login. Its series come with MyAnimeList's ids only:
 * AniList's cards for them are asked apart (anilist.ts byMal), a page at a time as the app brings
 * them in, so a long list never holds up the call that reads it.
 */

const API = 'https://api.myanimelist.net/v2';
/** Series a page of the list holds, the most MyAnimeList gives. */
const PAGE = 1000;
/** Novels are on a reader's manga list too, and aren't read here. */
const NOVELS = new Set(['novel', 'light_novel']);
/** Where a series is on a reader's list, by Breader's names: rereading is reading. */
const STATUS: Record<string, ListStatus> = {
  reading: 'reading',
  plan_to_read: 'planning',
  completed: 'completed',
  on_hold: 'paused',
  dropped: 'dropped',
};

interface RawItem {
  node?: { id?: number; title?: string; media_type?: string; num_chapters?: number } | null;
  list_status?: { status?: string; num_chapters_read?: number; is_rereading?: boolean; updated_at?: string } | null;
}
interface RawPage {
  data?: RawItem[];
  paging?: { next?: string };
}

export interface Mal {
  /** A reader's manga list by their user name, novels left out; each entry's card is null, for AniList to fill in. */
  readerList(user: string): Promise<ListEntry[]>;
}

const unreachable = () => new ApiError(503, 'mal_unreachable', 'Breader can’t reach MyAnimeList just now. Try again in a minute.');
const busy = () => new ApiError(503, 'mal_busy', 'MyAnimeList is busy just now. Try again in a minute.');
const MINUTE = 60_000;

/** A time MyAnimeList writes (2017-11-11T19:51:22+00:00), in ms; null when it's missing or not a time. */
export function timeOf(s: string | undefined): number | null {
  if (!s) return null;
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) return null;
  return ms;
}

/** A page's series as Breader keeps them. */
export function entriesOf(items: RawItem[]): ListEntry[] {
  const entries: ListEntry[] = [];
  for (const item of items) {
    const id = item.node?.id;
    const title = item.node?.title?.trim();
    if (!id || !title || NOVELS.has(item.node?.media_type ?? '')) continue;
    let status = STATUS[item.list_status?.status ?? ''];
    if (!status) continue;
    if (item.list_status?.is_rereading) status = 'reading';
    const chapters = Math.max(0, item.list_status?.num_chapters_read ?? 0);
    entries.push({ id, title, status, chapters, of: chaptersIn(item.node?.num_chapters), at: timeOf(item.list_status?.updated_at), card: null });
  }
  return entries;
}

/** The next page's address, only when it's MyAnimeList's own. */
function nextOf(page: RawPage): string | null {
  const next = page.paging?.next;
  if (!next) return null;
  try {
    const url = new URL(next);
    if (url.origin === new URL(API).origin) return url.toString();
  } catch {
    // Not an address: there's no next page.
  }
  return null;
}

export function makeMal(opts: { clientId: string; fetch?: typeof fetch; pace?: [number, number] }): Mal {
  const fetchFn = opts.fetch ?? fetch;
  // MyAnimeList names no limit; it answers too many calls with 429. A call a second keeps well under it.
  const [count, per] = opts.pace ?? [60, MINUTE];
  const pace = new Pace(count, per, 20_000, { name: 'mal:api' });

  async function page(url: string): Promise<RawPage> {
    try {
      await pace.take();
    } catch (err) {
      if (err instanceof Busy) throw busy();
      throw err;
    }
    let res: Response;
    try {
      res = await fetchFn(url, {
        headers: { 'x-mal-client-id': opts.clientId, accept: 'application/json', 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      log.warn({ err }, 'MyAnimeList didn’t answer');
      throw unreachable();
    }
    // Not found, or a list kept private.
    if (res.status === 404 || res.status === 403) throw noList();
    if (res.status === 429) {
      const after = Number(res.headers.get('retry-after')) * 1000;
      let wait = 30_000;
      if (after > 0) wait = Math.min(MINUTE, after);
      pace.hold(Date.now() + wait);
      throw busy();
    }
    const body = (await res.json().catch(() => null)) as RawPage | null;
    if (!res.ok || !body) {
      log.warn({ status: res.status }, 'MyAnimeList refused a call');
      throw unreachable();
    }
    return body;
  }

  return {
    async readerList(user) {
      const first = new URL(`${API}/users/${encodeURIComponent(user)}/mangalist`);
      first.searchParams.set('fields', 'list_status,media_type,num_chapters');
      first.searchParams.set('limit', String(PAGE));
      first.searchParams.set('nsfw', 'true');
      const entries: ListEntry[] = [];
      let url: string | null = first.toString();
      while (url) {
        const got = await page(url);
        entries.push(...entriesOf(got.data ?? []));
        url = nextOf(got);
      }
      return entries;
    },
  };
}
