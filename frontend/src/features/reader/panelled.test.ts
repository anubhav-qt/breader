import { describe, expect, it, vi } from 'vitest';
import type { MangaKind } from '@breader/shared/manga';
import type { MangaBook } from '../../books/types';
import { panelled } from './settings';

// Settings sync through the server, which a test has none of.
vi.mock('../../data/sync', () => ({ record: () => undefined }));

/** A manga read from a catalogue, of this origin (left out: its page wasn't reached). */
function fromCatalogue(origin: MangaKind | null | undefined): MangaBook {
  const remote: Record<string, unknown> = { name: 'MangaDex', series: 's', page: null, chapters: [] };
  if (origin !== undefined) remote.origin = origin;
  return { remote } as unknown as MangaBook;
}

/** A manga file the reader added. */
const aFile = {} as MangaBook;

describe('a manga read a panel at a time', () => {
  it('is manga from Japan, a file, or one whose page could not be reached', () => {
    expect(panelled(fromCatalogue('manga'))).toBe(true);
    expect(panelled(aFile)).toBe(true);
    expect(panelled(fromCatalogue(undefined))).toBe(true);
  });

  it('is never a manhwa, manhua, comic or one of no known kind', () => {
    expect(panelled(fromCatalogue('manhwa'))).toBe(false);
    expect(panelled(fromCatalogue('manhua'))).toBe(false);
    expect(panelled(fromCatalogue('comics'))).toBe(false);
    expect(panelled(fromCatalogue(null))).toBe(false);
  });
});
