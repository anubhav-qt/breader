import type { FeedLibrary, ShelfBook } from '@breader/shared/protocol';

/** How the feed is ordered: most saved first, or newest first. */
export type FeedSort = 'popular' | 'new';

/** A public library's name in the feed: its own, or its short id's for one with none. */
export function feedName(l: FeedLibrary): string {
  if (l.name) return l.name;
  return `${l.tag}’s shared library`;
}

/** The feed's libraries whose name, or a book's title, has the search in it, in the order picked. */
export function feedOrder(
  libraries: FeedLibrary[],
  booksOf: (token: string) => ShelfBook[],
  search: string,
  sort: FeedSort,
): FeedLibrary[] {
  const q = search.trim().toLowerCase();
  const shown = libraries.filter((l) => {
    if (!q) return true;
    if (feedName(l).toLowerCase().includes(q)) return true;
    return booksOf(l.token).some((b) => b.title.toLowerCase().includes(q));
  });
  if (sort === 'new') {
    shown.sort((a, b) => b.updatedAt - a.updatedAt);
  } else {
    shown.sort((a, b) => {
      if (a.saves !== b.saves) return b.saves - a.saves;
      return b.updatedAt - a.updatedAt;
    });
  }
  return shown;
}

/**
 * Whether a library in the feed shows on a shelf: it has some there, and while 18+ is hidden, none
 * of them is 18+ (lib/adultShown.ts).
 */
export function onFeedShelf(l: FeedLibrary, manga: boolean, adultShown: boolean): boolean {
  let count = l.books;
  let adult = l.adultBooks;
  if (manga) {
    count = l.manga;
    adult = l.adult;
  }
  if (count === 0) return false;
  if (adultShown) return true;
  return !adult;
}
