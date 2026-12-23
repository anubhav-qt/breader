// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { loadRecord, openApart, titleFromName } from './load';
import type { BookRecord } from './types';

vi.mock('./text', () => ({ parseText: () => ({ kind: 'flow', sections: [{ title: 'One', html: '<p>Words.</p>', words: 1 }], toc: [], words: 1, cleanup: vi.fn() }) }));
vi.stubGlobal('fetch', async () => ({ ok: true, blob: async () => ({ arrayBuffer: async () => new ArrayBuffer(1) }) }));

describe('a book’s name from its file’s', () => {
  it('is its words, without the ending', () => {
    expect(titleFromName('the_slow-river.epub')).toBe('The slow river');
  });
  it('drops unseen marks that would turn it round', () => {
    expect(titleFromName('\u202eabc.txt')).toBe('Abc');
    expect(titleFromName('\u200fسلام \u2067x\u2069.txt')).toBe('سلام x');
  });
});

describe('a book open in the reader', () => {
  const rec = { id: 'b1', title: 'One', format: 'TXT', source: 'sample', url: '/one.txt' } as BookRecord;

  it('is the same one when it’s opened again, and never the one opened apart to make an audiobook', async () => {
    const reading = await loadRecord(rec);
    const apart = await openApart(rec);
    apart.cleanup?.();
    expect(apart).not.toBe(reading);
    expect(reading.cleanup).not.toHaveBeenCalled();
    expect(await loadRecord(rec)).toBe(reading);
  });
});
