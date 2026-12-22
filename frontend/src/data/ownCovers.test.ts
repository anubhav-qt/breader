// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import type { BookRecord } from '../books/types';
import { broken, disk, mend } from '../lib/fakeDisk';
import type { Library, RemovedBook } from './useLibrary';

/* The reader's own covers are read only for the cards they've come near, and shown in as few goes as they can be. */

vi.mock('idb-keyval', async () => (await import('../lib/fakeDisk')).keyval);
vi.mock('../lib/api', () => ({
  api: { via: 'home', onVia: () => {}, get: () => Promise.reject(new Error('away')), post: () => Promise.reject(new Error('away')) },
  ApiError: class extends Error {},
  OfflineError: class extends Error {},
}));

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const book = (n: number, hasCover = true): BookRecord => ({ id: `b${n}`, title: `Book ${n}`, author: '', format: 'EPUB', source: 'file', shared: false, addedAt: n, words: 0, color: 'rose', hasCover, coverOk: true, progress: 0, line: '', lastOpened: n });
const urls = vi.fn(() => `blob:${urls.mock.calls.length}`);
const rest = () => new Promise((done) => { setTimeout(done, 80); });

/** The app opened, with what it has shown counted. */
async function open() {
  vi.resetModules();
  const { act, createElement } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { useLibrary, wantCover } = await import('./useLibrary');
  let shown = 0;
  let lib!: Library;
  function App() {
    shown += 1;
    lib = useLibrary();
    return null;
  }
  await act(async () => {
    createRoot(document.createElement('div')).render(createElement(App));
    await rest();
  });
  /** Cards coming near one after another, as a page scrolls; gives how often the app was drawn for them. */
  const want = async (...ids: string[]) => {
    const before = shown;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
    for (const id of ids) {
      wantCover(id);
      await new Promise((done) => { setTimeout(done, 3); });
    }
    await rest();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    return shown - before;
  };
  /** What a reader does, and a moment for it to show. */
  const after = (run: () => Promise<unknown>) => act(async () => {
    await run();
    await rest();
  });
  return { lib: () => lib, after, covers: () => Object.keys(lib.covers).sort(), want };
}

beforeEach(() => {
  mend();
  urls.mockClear();
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: urls, revokeObjectURL: () => {} }));
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_: string, run: () => unknown) => run() } });
  const books = Array.from({ length: 50 }, (_, n) => book(n, n !== 7));
  disk.set('records', books);
  for (const b of books) if (b.hasCover) disk.set(`cover:${b.id}`, 'picture');
});

it('reads no cover before its card comes near', async () => {
  const app = await open();
  expect(app.covers()).toEqual([]);
  expect(urls).not.toHaveBeenCalled();
});

it('shows the covers of the cards that did, all in one go, each read once', async () => {
  const app = await open();
  expect(await app.want('b1', 'b2', 'b3', 'b7', 'nobody')).toBe(1);
  expect(app.covers()).toEqual(['b1', 'b2', 'b3']);
  expect(await app.want('b1', 'b2')).toBe(0);
  expect(urls).toHaveBeenCalledTimes(3);
});

it('leaves a cover that can’t be read for later', async () => {
  const app = await open();
  broken.read = ['cover:b4'];
  await app.want('b4');
  expect(app.covers()).toEqual([]);
});

it('lets go of a removed book’s cover, and shows it again once it’s put back', async () => {
  const app = await open();
  await app.want('b1', 'b2');
  let removed: RemovedBook | null = null;
  await app.after(async () => { removed = await app.lib().removeBook('b1'); });
  expect(app.covers()).toEqual(['b2']);
  await app.after(() => app.lib().restoreBook(removed!));
  expect(app.covers()).toEqual(['b1', 'b2']);
});
