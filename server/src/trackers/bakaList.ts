import { MOST_MAL_IDS, type AniCard, type ListEntry } from '@breader/shared';
import type { BakaListed } from './sites.ts';

/*
 * A reader's MangaBaka list for Import list: MangaBaka has no list by user name, so it's read with
 * the library's MangaBaka login (sites.ts list). Each series takes AniList's card by its AniList id,
 * else by its MyAnimeList id, for the import to find where it's read; one with neither has none and
 * the import names it as missing.
 */

/** AniList's cards, by AniList ids and by MyAnimeList ids (manga/anilist.ts), MOST_MAL_IDS at a time. */
export interface CardHands {
  byIds(ids: number[]): Promise<Record<string, AniCard>>;
  byMal(ids: number[]): Promise<Record<string, AniCard>>;
}

/** Cards for every id, asked a page at a time; each id once. */
async function cardsFor(ids: number[], ask: (ids: number[]) => Promise<Record<string, AniCard>>): Promise<Record<string, AniCard>> {
  const unique = [...new Set(ids)];
  const cards: Record<string, AniCard> = {};
  for (let i = 0; i < unique.length; i += MOST_MAL_IDS) {
    Object.assign(cards, await ask(unique.slice(i, i + MOST_MAL_IDS)));
  }
  return cards;
}

export async function bakaEntries(listed: BakaListed[], hands: CardHands): Promise<ListEntry[]> {
  const aniIds: number[] = [];
  for (const one of listed) {
    if (one.anilist !== null) aniIds.push(one.anilist);
  }
  const byId = await cardsFor(aniIds, (ids) => hands.byIds(ids));

  const cardOf = (one: BakaListed): AniCard | null => {
    if (one.anilist === null) return null;
    return byId[one.anilist] ?? null;
  };
  // AniList doesn't know the AniList id, or there's none: by MyAnimeList's.
  const malIds: number[] = [];
  for (const one of listed) {
    if (cardOf(one) === null && one.mal !== null) malIds.push(one.mal);
  }
  const byMal = await cardsFor(malIds, (ids) => hands.byMal(ids));

  return listed.map((one) => {
    let card = cardOf(one);
    if (card === null && one.mal !== null) card = byMal[one.mal] ?? null;
    return { id: one.id, title: one.title, status: one.status, chapters: one.chapters, of: one.of, at: one.at, card };
  });
}
