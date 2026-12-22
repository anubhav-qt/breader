import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLACE_PER, placeChapter, placeKey } from '@breader/shared/manga';
import type { PullResponse } from '@breader/shared/protocol';
import type { BookEdit, BookRecord, ReadState } from '../books/types';

/*
 * What the library keeps as a series is read on: its mark by chapter, from this device or another,
 * and its place on the reader's list.
 */

const disk = new Map<string, unknown>();
let queued: Array<{ type: string; edit?: unknown }> = [];

vi.mock('../lib/store', () => ({
  store: {
    get: async (k: string) => disk.get(k),
    set: async (k: string, v: unknown) => { disk.set(k, v); return true; },
    save: async (all: Record<string, unknown>) => { for (const [k, v] of Object.entries(all)) disk.set(k, v); },
    del: async (k: string) => { disk.delete(k); },
  },
  Cleared: class extends Error {},
}));
vi.mock('../lib/tabs', () => ({ withData: <T>(fn: () => Promise<T>) => fn(), tell: () => {}, onNews: () => () => {} }));
vi.mock('./sync', () => ({
  adopt: async () => {},
  queueLocked: async (muts: typeof queued) => { queued.push(...muts); },
  enterAccount: async () => ({}),
  startSync: async () => {},
  toWire: (r: unknown) => r,
  fromWire: (r: unknown) => r,
  editFromWire: (e: unknown) => e,
}));
vi.mock('../books/load', () => ({ forget: () => {} }));
vi.mock('../books/remote', () => ({ remoteOf: () => null }));
vi.mock('../lib/report', () => ({ report: () => {} }));
vi.mock('./sharedAdds', () => ({ queueSharedAdd: async () => {}, sendSharedAdds: async () => {} }));
vi.mock('./shelf', () => ({ shelfCover: () => null }));

const series: BookRecord = {
  id: 's1', title: 'A series', author: '', format: 'CBZ', source: 'remote', url: 'mangadex:x', shared: false, addedAt: 1, words: 0, color: 'rose', progress: 0, line: '', lastOpened: 1,
};
const book: BookRecord = { ...series, id: 'b1', format: 'EPUB', source: 'file', url: undefined };

const at = (ch: number, page: number, progress: number, over: { n?: number } = {}) => ({
  pos: { section: page, block: (placeKey(ch) + 1) * PLACE_PER + page, offset: 0 }, progress, line: `Ch. ${ch}`, ...over,
});
const read = (mark: ReturnType<typeof at>, lastOpened = 5): ReadState => ({ pos: mark.pos, progress: mark.progress, line: mark.line, lastOpened, mark });

/** The library module over this browser's disk, holding these. */
async function library(over: { records?: BookRecord[]; reads?: Record<string, ReadState>; edits?: Record<string, BookEdit> } = {}) {
  disk.set('records', over.records ?? [series, book]);
  disk.set('reads', over.reads ?? {});
  disk.set('edits', over.edits ?? {});
  vi.resetModules();
  const lib = await import('./useLibrary');
  // Its first save reads what's on disk.
  await lib.makeKey();
  queued = [];
  return lib;
}

/** Every change saved. */
const saved = () => new Promise((done) => { setTimeout(done, 450); });
const edits = () => disk.get('edits') as Record<string, BookEdit>;
const reads = () => disk.get('reads') as Record<string, ReadState>;

beforeEach(() => {
  disk.clear();
  vi.stubGlobal('window', { setTimeout, clearTimeout, location: { hash: '' } });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('a paused series read on', () => {
  it('is Reading once its next chapter is finished, here and on the server', async () => {
    const lib = await library({ reads: { s1: read(at(11, 0, 0.5)) }, edits: { s1: { status: 'paused' } } });
    lib.saveReading('s1', read(at(11, 9, 0.52)));
    await saved();
    expect(edits().s1.status).toBe('paused');
    lib.saveReading('s1', read(at(12, 0, 0.55)));
    lib.saveReading('s1', read(at(12, 1, 0.56)));
    await saved();
    expect(edits().s1.status).toBe('reading');
    expect(queued.filter((m) => m.type === 'edit.put').map((m) => m.edit)).toEqual([{ status: 'reading' }]);
  });

  it('is left alone when it’s a book, whatever its status', async () => {
    const lib = await library({ edits: { b1: { status: 'paused' } } });
    lib.saveReading('b1', read(at(12, 0, 0.55)));
    await saved();
    expect(edits().b1.status).toBe('paused');
  });
});

describe('a place read on another device', () => {
  const pulled = (mark: ReturnType<typeof at>, bookId: string): PullResponse => ({ rev: 2, books: [], reads: [{ bookId, read: read(mark, 1) }], settings: null });
  const data = (mark: ReturnType<typeof at>, bookId: string) => ({ records: [series, book], reads: { [bookId]: read(mark) }, edits: {}, key: 'k' });

  it('never takes a series back to a chapter that was further through when it had fewer', async () => {
    const { mergePull } = await library();
    const here = at(55, 5, 0.9);
    expect(mergePull(data(here, 's1'), pulled(at(49, 10, 0.98), 's1'), []).next.reads.s1.mark).toBe(here);
    const there = mergePull(data(at(49, 10, 0.98), 's1'), pulled(here, 's1'), []).next.reads.s1;
    expect(placeChapter(there.mark!.pos)).toBe(55);
  });

  it('of a book goes by how far through it is', async () => {
    const { mergePull } = await library();
    const next = mergePull(data(at(49, 10, 0.2), 'b1'), pulled(at(3, 0, 0.6), 'b1'), []).next;
    expect(next.reads.b1.mark!.progress).toBe(0.6);
  });
});

describe('two copies of one shared series, made on two devices', () => {
  const first: BookRecord = { ...series, id: 'c1', origin: 'shared1', addedAt: 1 };
  const second: BookRecord = { ...series, id: 'c2', origin: 'shared1', addedAt: 2 };

  it('fold into the first, at the later chapter of the two', async () => {
    const lib = await library({ records: [second, first], reads: { c1: read(at(49, 10, 0.98)), c2: read(at(55, 5, 0.9)) } });
    lib.foldCopies();
    await saved();
    expect((disk.get('records') as BookRecord[]).map((r) => r.id)).toEqual(['c1']);
    expect(placeChapter(reads().c1.mark!.pos)).toBe(55);
  });
});

describe('a series or a book marked finished', () => {
  const card = { progress: 0, line: '', lastOpened: 1 };

  it('is completed at the chapter it was read to, then back there once taken back, for a series', async () => {
    const lib = await library({ reads: { s1: { ...read(at(40, 3, 0.8)), pos: at(5, 0, 0.1).pos } } });
    lib.setFinished('s1', true, card);
    await saved();
    expect(reads().s1.mark).toMatchObject({ progress: 1, n: 1 });
    expect(placeChapter(reads().s1.mark!.pos)).toBe(40);
    expect(edits().s1.status).toBe('completed');
    lib.setFinished('s1', false, card);
    await saved();
    expect(reads().s1.mark).toMatchObject({ progress: 0.8, n: 2 });
    expect(placeChapter(reads().s1.mark!.pos)).toBe(40);
    expect(edits().s1.status).toBeUndefined();
  });

  it('is finished in the same reading, for a book', async () => {
    const lib = await library({ reads: { b1: read(at(3, 0, 0.4, { n: 2 })) } });
    lib.setFinished('b1', true, card);
    await saved();
    expect(reads().b1.mark).toMatchObject({ progress: 1, n: 2 });
  });

  it('is finished all the same when it was never opened', async () => {
    const lib = await library();
    lib.setFinished('s1', true, card);
    await saved();
    expect(reads().s1.mark).toMatchObject({ progress: 1, n: 1 });
  });
});
