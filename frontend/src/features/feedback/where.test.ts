import { describe, expect, it } from 'vitest';
import { parseHash } from '../../lib/route';
import { whereIn, whereInBook } from './where';

describe('where a bug was seen', () => {
  it.each([
    ['', 'library'],
    ['#/shared', 'shared'],
    ['#/public', 'shared'],
    ['#/public/abc123', 'shared'],
    ['#/browse', 'browse'],
    ['#/manga/some-series', 'browse'],
    ['#/read/alice', 'reading'],
  ])('at %s is %s', (hash, where) => {
    expect(whereIn(parseHash(hash))).toBe(where);
  });

  it('in a book is reading, or listening while a voice reads it; a manga is a manga', () => {
    expect(whereInBook('flow', false)).toBe('reading');
    expect(whereInBook('pdf', false)).toBe('reading');
    expect(whereInBook('flow', true)).toBe('listening');
    expect(whereInBook('manga', false)).toBe('manga');
  });
});
