import { seriesName, type MangaLink } from '@breader/shared';
import { copyOf } from '../manga/keeper.ts';

/*
 * A series' ids on AniList and MyAnimeList, for one in My manga that no import gave them: by the
 * links on its MangaDex page, which name both, or else by AniList's series of the same name.
 */

/** What finding ids asks of the sites: apart, so it can be tried without them. */
export interface IdHands {
  /** A MangaDex series' links. */
  mangadexLinks(seriesId: string): Promise<MangaLink[]>;
  /** AniList's series for a title: its id and every name it goes by; null when it finds none. */
  findByName(title: string): Promise<{ id: number; names: string[] } | null>;
  /** A series' MyAnimeList id by its AniList id; null when AniList knows none. */
  malIdOf(anilistId: number): Promise<number | null>;
}

export interface FoundIds {
  anilist: number | null;
  mal: number | null;
}

/** The number in a link to a series on AniList or MyAnimeList; null for any other link. */
export function idIn(url: string, tracker: 'anilist' | 'mal'): number | null {
  let pattern = /^https?:\/\/(?:www\.)?anilist\.co\/manga\/(\d+)/;
  if (tracker === 'mal') pattern = /^https?:\/\/(?:www\.)?myanimelist\.net\/manga\/(\d+)/;
  const m = pattern.exec(url);
  if (!m) return null;
  return Number(m[1]);
}

/** Whether AniList's series goes by the same name as ours, the way a series' page tells (MangaPage). */
export function sameName(title: string, names: string[]): boolean {
  const ours = seriesName(title).key;
  if (ours === '') return false;
  return names.some((n) => seriesName(n).key === ours);
}

/**
 * A series' ids by where it's read from (url) and its title. Both found are sure: MangaDex names
 * them itself, and a name must match AniList's whole.
 */
export async function idsOf(url: string, title: string, hands: IdHands): Promise<FoundIds> {
  const found: FoundIds = { anilist: null, mal: null };
  // The first copy is the series; the ones after only fill in its chapters.
  const copy = copyOf(url.split('|')[0]);
  if (copy?.kind === 'mangadex') {
    const links = await hands.mangadexLinks(copy.series);
    for (const link of links) {
      if (found.anilist === null) found.anilist = idIn(link.url, 'anilist');
      if (found.mal === null) found.mal = idIn(link.url, 'mal');
    }
  }
  if (found.anilist === null) {
    const named = await hands.findByName(title);
    if (named && sameName(title, named.names)) found.anilist = named.id;
  }
  if (found.anilist !== null && found.mal === null) found.mal = await hands.malIdOf(found.anilist);
  return found;
}
