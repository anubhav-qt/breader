import type { Tracker } from '@breader/shared';
import type { Env } from '../env.ts';
import type { Manga } from '../manga/index.ts';
import type { IdHands } from './ids.ts';
import { makeAniListSite, makeMalSite, type AniListSite, type Site } from './sites.ts';

/**
 * AniList and MyAnimeList, each where this server has its app's id and secret. AniList is made
 * either way: it tells a series' MyAnimeList id with no login, so a server with MyAnimeList alone
 * still finds them.
 */
export function makeTrackerSites(env: Pick<Env, 'ANILIST_CLIENT_ID' | 'ANILIST_CLIENT_SECRET' | 'MAL_CLIENT_ID' | 'MAL_CLIENT_SECRET'>): {
  sites: Partial<Record<Tracker, Site>>;
  anilist: AniListSite;
} {
  const sites: Partial<Record<Tracker, Site>> = {};
  const anilist = makeAniListSite({ clientId: env.ANILIST_CLIENT_ID ?? '', clientSecret: env.ANILIST_CLIENT_SECRET ?? '' });
  if (env.ANILIST_CLIENT_ID && env.ANILIST_CLIENT_SECRET) sites.anilist = anilist;
  if (env.MAL_CLIENT_ID && env.MAL_CLIENT_SECRET) {
    sites.mal = makeMalSite({ clientId: env.MAL_CLIENT_ID, clientSecret: env.MAL_CLIENT_SECRET });
  }
  return { sites, anilist };
}

/** Finding a series' ids through the manga module's MangaDex and AniList, and AniList's own site for MyAnimeList ids. */
export function trackerIds(manga: Manga, anilist: AniListSite): IdHands {
  return {
    async mangadexLinks(seriesId) {
      const series = await manga.series(seriesId, true);
      return series.links;
    },
    async findByName(title) {
      const about = await manga.anilist.find(title, true);
      if (!about) return null;
      return { id: about.id, names: about.names };
    },
    async malIdOf(anilistId) {
      return anilist.malIdOf(anilistId);
    },
  };
}
