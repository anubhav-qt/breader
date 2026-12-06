import type { ListEntry, TrackerList } from '@breader/shared/manga';
import type { ListLots } from './bringIn';

/*
 * A list the server gives a page at a time (MangaBaka's, Import list): read up to its first page with
 * any manga, so the dialog can say a list has none, then each later page as the import asks for it.
 */

/** Reads one page of a list, from 1. */
export type PageReader = (page: number) => Promise<TrackerList>;

/** The list as lots, a page each, its first with any manga read already; null when it has none. */
export async function listInPages(read: PageReader): Promise<ListLots | null> {
  let first = await read(1);
  let next = first.next ?? null;
  // A page of only novels or deleted series has nothing to bring in, but the list goes on.
  while (first.entries.length === 0 && next !== null) {
    first = await read(next);
    next = first.next ?? null;
  }
  if (first.entries.length === 0) return null;
  return pagesFrom(first.entries, next, read);
}

async function* pagesFrom(entries: ListEntry[], after: number | null, read: PageReader): AsyncGenerator<ListEntry[]> {
  yield entries;
  let next = after;
  while (next !== null) {
    const page = await read(next);
    yield page.entries;
    next = page.next ?? null;
  }
}
