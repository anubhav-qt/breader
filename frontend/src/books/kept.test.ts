import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteChapter } from './types';

/*
 * The keeping queue with a store in memory and pages that come when the test lets them: one
 * chapter stopped on its own, a waiting one taken out, and chapters that won't come.
 */

const store = new Map<string, unknown>();
/** A remove cut off part way, as when the page closes. */
let cutOff = false;
let slowNotes = false;
/** Holds a chapter's CBZ while it's packed, until let through. */
let packing: Promise<void> | null = null;
let packed: () => void = () => {};
const holdPacking = () => { packing = new Promise((r) => { packed = r; }); };
vi.mock('idb-keyval', () => ({
  createStore: () => ({}),
  get: async (k: string) => {
    // Slow notes, so two changes to one overlap.
    if (slowNotes && k.startsWith('series:')) await new Promise((r) => setTimeout(r, 10));
    // A copy, as IndexedDB gives.
    return structuredClone(store.get(k));
  },
  set: async (k: string, v: unknown) => {
    if (k.startsWith('cbz:') && packing) await packing;
    store.set(k, v);
  },
  del: async (k: string) => {
    // The page closes here: nothing after it runs.
    if (k.startsWith('cbz:') && cutOff) await new Promise(() => {});
    store.delete(k);
  },
  keys: async () => [...store.keys()],
}));

/** Chapters whose pages never come, and a gate holding every page back until it's opened. */
const broken = new Set<string>();
let gate: Promise<void> = Promise.resolve();
let open: () => void = () => {};
const shut = () => { gate = new Promise((r) => { open = r; }); };

vi.mock('../lib/mangadex', () => ({
  readMangaPrefs: () => ({ saver: false }),
  sources: { page: vi.fn(), pages: vi.fn() },
  mangadex: {
    page: async (chapter: string) => {
      await gate;
      if (broken.has(chapter)) throw new Error('A page wouldn’t come.');
      return new Blob(['picture'], { type: 'image/jpeg' });
    },
  },
}));
vi.mock('../data/sync', () => ({ flush: async () => {} }));
vi.mock('../lib/api', () => ({ ApiError: class ApiError extends Error { code = ''; } }));

const kept = await import('./kept');

const chapter = (id: string, pages = 2): RemoteChapter => ({ id, label: `Ch. ${id}`, title: null, number: Number(id), first: 0, pages, external: null, groups: [] });

/** Waits until keeping says this is so. */
async function until(check: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('It never came to be.');
}

const idle = () => kept.keepingOf('s').now === null && kept.keepingOf('s').queued === 0;

beforeEach(async () => {
  await until(idle).catch(() => kept.stopKeeping());
  await until(idle);
  store.clear();
  broken.clear();
  gate = Promise.resolve();
  cutOff = false;
  slowNotes = false;
  packing = null;
});

describe('keeping chapters one by one', () => {
  it('keeps each chapter asked for, whole', async () => {
    kept.keepChapters('s', [chapter('1'), chapter('2')]);
    await until(idle);
    const note = await kept.keptNote('s');
    expect(note['1']?.done).toBe(true);
    expect(note['2']?.done).toBe(true);
  });

  it('stops the chapter under way alone, and the next still comes', async () => {
    shut();
    kept.keepChapters('s', [chapter('1'), chapter('2')]);
    await until(() => kept.keepingOf('s').now?.chapter === '1');
    kept.stopChapter('1');
    open();
    await until(idle);
    const note = await kept.keptNote('s');
    expect(note['1']?.done).toBe(false);
    expect(note['2']?.done).toBe(true);
  });

  it('takes a waiting chapter out, and keeps the rest', async () => {
    shut();
    kept.keepChapters('s', [chapter('1'), chapter('2'), chapter('3')]);
    await until(() => kept.keepingOf('s').now?.chapter === '1');
    kept.stopChapter('2');
    expect(kept.keepingOf('s').waiting).toEqual(['3']);
    open();
    await until(idle);
    const note = await kept.keptNote('s');
    expect(note['1']?.done).toBe(true);
    expect(note['2']).toBeUndefined();
    expect(note['3']?.done).toBe(true);
  });

  it('marks a chapter that won’t come, and clears it when asked again', async () => {
    broken.add('1');
    kept.keepChapters('s', [chapter('1'), chapter('2')]);
    await until(idle);
    expect(kept.keepingOf('s').missed).toContain('1');
    expect((await kept.keptNote('s'))['2']?.done).toBe(true);
    broken.delete('1');
    kept.keepChapters('s', [chapter('1')]);
    expect(kept.keepingOf('s').missed).not.toContain('1');
    await until(idle);
    expect((await kept.keptNote('s'))['1']?.done).toBe(true);
  });

  it('gives up after three in a row, marking those still waiting as not come', async () => {
    for (const id of ['1', '2', '3']) broken.add(id);
    kept.keepChapters('s', [chapter('1'), chapter('2'), chapter('3'), chapter('4')]);
    await until(idle);
    const { missed } = kept.keepingOf('s');
    for (const id of ['1', '2', '3', '4']) expect(missed).toContain(id);
    expect((await kept.keptNote('s'))['4']).toBeUndefined();
  });

  it('lets go of a kept chapter while another comes, and the rest still come', async () => {
    kept.keepChapters('s', [chapter('1')]);
    await until(idle);
    shut();
    kept.keepChapters('s', [chapter('2'), chapter('3')]);
    await until(() => kept.keepingOf('s').now?.chapter === '2');
    await kept.letGo('s', ['1']);
    expect(kept.keepingOf('s').waiting).toEqual(['3']);
    open();
    await until(idle);
    const note = await kept.keptNote('s');
    expect(note['1']).toBeUndefined();
    expect(store.has('cbz:1')).toBe(false);
    expect(note['2']?.done).toBe(true);
    expect(note['3']?.done).toBe(true);
  });

  it('lets go of the chapter under way, with what it brought, and the next still comes', async () => {
    shut();
    kept.keepChapters('s', [chapter('1'), chapter('2')]);
    await until(() => kept.keepingOf('s').now?.chapter === '1');
    await kept.letGo('s', ['1']);
    open();
    await until(idle);
    const note = await kept.keptNote('s');
    expect(note['1']).toBeUndefined();
    expect([...store.keys()].filter((k) => k.startsWith('1:'))).toEqual([]);
    expect(note['2']?.done).toBe(true);
  });

  it('lets go of a chapter removed while it was packed, never noting it kept', async () => {
    holdPacking();
    kept.keepChapters('s', [chapter('1')]);
    await until(() => kept.keepingOf('s').now?.done === 2);
    await kept.letGo('s', ['1']);
    packed();
    await until(idle);
    const note = await kept.keptNote('s');
    expect(note['1']).toBeUndefined();
    expect(store.has('cbz:1')).toBe(false);
  });

  it('downloads again a chapter removed while it came, when Undo asks at once', async () => {
    shut();
    kept.keepChapters('s', [chapter('1')]);
    await until(() => kept.keepingOf('s').now?.chapter === '1');
    await kept.letGo('s', ['1']);
    kept.keepChapters('s', [chapter('1')]);
    open();
    await until(idle);
    expect((await kept.keptNote('s'))['1']?.done).toBe(true);
    expect(store.has('cbz:1')).toBe(true);
  });

  it('keeps a series’ next chapter after the series was let go of while its chapter failed', async () => {
    shut();
    broken.add('1');
    kept.keepChapters('s', [chapter('1')]);
    await until(() => kept.keepingOf('s').now?.chapter === '1');
    await kept.letGo('s');
    open();
    await until(idle);
    broken.clear();
    kept.keepChapters('s', [chapter('2')]);
    await until(idle);
    expect((await kept.keptNote('s'))['2']?.done).toBe(true);
  });

  it('gives up only on the series whose chapters won’t come', async () => {
    for (const id of ['1', '2', '3']) broken.add(id);
    kept.keepChapters('a', [chapter('1'), chapter('2'), chapter('3')]);
    kept.keepChapters('s', [chapter('4')]);
    await until(() => idle() && kept.keepingOf('a').now === null);
    expect(kept.keepingOf('s').missed).not.toContain('4');
    expect((await kept.keptNote('s'))['4']?.done).toBe(true);
  });

  it('lets go of one series and the others still come', async () => {
    shut();
    kept.keepChapters('a', [chapter('1')]);
    kept.keepChapters('s', [chapter('2')]);
    await until(() => kept.keepingOf('a').now?.chapter === '1');
    await kept.letGo('a');
    open();
    await until(() => idle() && kept.keepingOf('a').now === null);
    expect((await kept.keptNote('a'))['1']).toBeUndefined();
    expect((await kept.keptNote('s'))['2']?.done).toBe(true);
  });

  it('forgets the chapters of a series let go of that wouldn’t come', async () => {
    broken.add('1');
    kept.keepChapters('s', [chapter('1')]);
    await until(idle);
    expect(kept.keepingOf('s').missed).toContain('1');
    await kept.letGo('s');
    expect(kept.keepingOf('s').missed).not.toContain('1');
  });

  it('keeps chapters asked for while keeping was stopping', async () => {
    shut();
    kept.keepChapters('s', [chapter('1')]);
    await until(() => kept.keepingOf('s').now?.chapter === '1');
    kept.stopKeeping();
    kept.keepChapters('s', [chapter('2')]);
    open();
    await until(idle);
    expect((await kept.keptNote('s'))['2']?.done).toBe(true);
  });

  it('never loses a chapter that comes in while another is let go of', async () => {
    kept.keepChapters('s', [chapter('1', 40)]);
    await until(idle);
    kept.keepChapters('s', [chapter('2')]);
    const removing = kept.letGo('s', ['1']);
    await until(idle);
    await removing;
    const note = await kept.keptNote('s');
    expect(note['1']).toBeUndefined();
    expect(note['2']?.done).toBe(true);
  });

  it('makes two changes to one note one after the other, so neither is written over', async () => {
    kept.keepChapters('s', [chapter('1'), chapter('2')]);
    await until(idle);
    slowNotes = true;
    await Promise.all([kept.letGo('s', ['1']), kept.letGo('s', ['2'])]);
    expect(await kept.keptNote('s')).toEqual({});
  });

  it('keeps a remove cut off part way noted, not kept, so it can be let go of again', async () => {
    kept.keepChapters('s', [chapter('1')]);
    await until(idle);
    cutOff = true;
    void kept.letGo('s', ['1']);
    await until(() => !store.has('1:0') && store.has('cbz:1'));
    await new Promise((r) => setTimeout(r, 20));
    expect((await kept.keptNote('s'))['1']?.done).toBe(false);
    cutOff = false;
    await kept.letGo('s', ['1']);
    expect((await kept.keptNote('s'))['1']).toBeUndefined();
    expect(store.has('cbz:1')).toBe(false);
  });

  it('tells each series only its own trouble', async () => {
    broken.add('1');
    kept.keepChapters('s', [chapter('1')]);
    await until(idle);
    expect(kept.keepingOf('s').failed).toBe('A page wouldn’t come.');
    expect(kept.keepingOf('t').failed).toBeNull();
    kept.keepChapters('t', [chapter('2')]);
    await until(() => kept.keepingOf('t').now === null && kept.keepingOf('t').queued === 0);
    expect(kept.keepingOf('s').failed).toBe('A page wouldn’t come.');
  });

  it('lets go of the chapters named, and keeps the others', async () => {
    kept.keepChapters('s', [chapter('1'), chapter('2')]);
    await until(idle);
    await kept.letGo('s', ['1']);
    const note = await kept.keptNote('s');
    expect(note['1']).toBeUndefined();
    expect(note['2']?.done).toBe(true);
  });
});
