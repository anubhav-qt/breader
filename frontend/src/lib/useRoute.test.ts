// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { MangaFound } from '@breader/shared/manga';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashOf, keepHere, keptNow, parseHash, PERSONAL, PUBLIC, sameRoute, type Kept, type Route } from './route';
import { useRoute, type Places } from './useRoute';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const series = (id: string, from: string) => ({ found: [{ card: { id } }] as unknown as MangaFound[], from });

describe('a place’s address', () => {
  const places: Array<[string, Route]> = [
    ['', PERSONAL],
    ['#/shared', { name: 'library', tab: 'shelf' }],
    ['#/public', PUBLIC],
    ['#/public/3fa94c', { ...PUBLIC, tag: '3fa94c' }],
    ['#/browse', { name: 'library', tab: 'browse' }],
    ['#/read/a%2Fb', { name: 'read', id: 'a/b' }],
    ['#/manga/al%3A30002', { name: 'series', id: 'al:30002' }],
  ];

  it('names it, and is read back as it', () => {
    for (const [hash, route] of places) {
      expect(hashOf(route)).toBe(hash);
      expect(parseHash(hash)).toEqual(route);
    }
  });

  it('is Personal for one that names nothing, or is cut off', () => {
    for (const hash of ['#', '#/', '#/nowhere', '#/read/', '#/manga/%', '#/publicly', '#/shared/x']) {
      expect(parseHash(hash)).toEqual(PERSONAL);
    }
    expect(parseHash('#/public/')).toEqual(PUBLIC);
  });

  it('tells two places apart', () => {
    expect(sameRoute(PUBLIC, { ...PUBLIC })).toBe(true);
    expect(sameRoute(PUBLIC, { ...PUBLIC, tag: 'a' })).toBe(false);
    expect(sameRoute(PUBLIC, PERSONAL)).toBe(false);
    expect(sameRoute({ name: 'read', id: '1' }, { name: 'read', id: '2' })).toBe(false);
  });
});

describe('the app’s place and the browser’s history', () => {
  let app: Places;
  let close = () => {};
  const moves: Array<[Route, Kept]> = [];

  /** The app opened, or reloaded, where the browser is. */
  function open() {
    close();
    const root = createRoot(document.createElement('div'));
    const App = () => {
      app = useRoute((route, kept) => { moves.push([route, kept]); });
      return null;
    };
    act(() => root.render(createElement(App)));
    close = () => act(() => root.unmount());
  }
  /** Something that steps through the history, which the browser does a moment later. */
  async function step(go: () => void) {
    const moved = new Promise((done) => { window.addEventListener('popstate', done, { once: true }); });
    await act(async () => {
      go();
      await moved;
    });
  }
  const back = () => step(() => window.history.back());

  beforeEach(() => {
    window.history.pushState(null, '', '/');
    moves.length = 0;
    open();
  });
  afterEach(() => {
    close();
    close = () => {};
  });

  it('goes to a tab, and Back comes back through each', async () => {
    act(() => app.openTab('public'));
    act(() => app.openTab('public', '3fa94c'));
    expect(window.location.hash).toBe('#/public/3fa94c');
    expect(app.library).toEqual({ ...PUBLIC, tag: '3fa94c' });
    await back();
    expect(app.library).toEqual(PUBLIC);
    await back();
    expect(app.library).toEqual(PERSONAL);
  });

  it('takes no step for the tab it’s on', () => {
    const steps = window.history.length;
    act(() => app.openTab('mine'));
    expect(window.history.length).toBe(steps);
  });

  it('keeps the library where it was under a book, a reload since or not', async () => {
    act(() => app.openTab('public', '3fa94c'));
    act(() => app.goTo({ name: 'read', id: 'b1' }, null));
    expect(app.library.tag).toBe('3fa94c');
    open();
    expect(app.route).toEqual({ name: 'read', id: 'b1' });
    expect(app.library).toEqual({ ...PUBLIC, tag: '3fa94c' });
    await step(() => app.goBack(app.library, null));
    expect(app.route).toEqual({ ...PUBLIC, tag: '3fa94c' });
    expect(window.location.hash).toBe('#/public/3fa94c');
  });

  it('keeps the series’ page a chapter was read from, and goes back to it', async () => {
    const page = series('s1', 'Browse');
    act(() => app.openTab('browse'));
    act(() => app.goTo({ name: 'series', id: 's1' }, page));
    act(() => app.goTo({ name: 'read', id: 'b1' }, page));
    open();
    expect(app.sheet).toEqual(page);
    await step(() => app.goBack({ name: 'series', id: 's1' }, page));
    expect(app.sheet).toEqual(page);
    await step(() => app.goBack(app.library, null));
    expect(app.sheet).toBeNull();
    expect(app.library.tab).toBe('browse');
  });

  it('goes back in place from an address opened as it is, never out of the app', () => {
    window.history.pushState(null, '', '/#/read/b1');
    open();
    const steps = window.history.length;
    act(() => app.goBack(app.library, null));
    expect(app.route).toEqual(PERSONAL);
    expect(window.location.hash).toBe('');
    expect(window.history.length).toBe(steps);
  });

  it('goes back a step from a place put in another’s stead', async () => {
    act(() => app.goTo({ name: 'read', id: 'b1' }, null));
    act(() => app.swap({ name: 'read', id: 'b2' }, null));
    const steps = window.history.length;
    await step(() => app.goBack(app.library, null));
    expect(app.route).toEqual(PERSONAL);
    expect(window.history.length).toBe(steps);
  });

  it('moves the library under a book with no step of its own', () => {
    act(() => app.goTo({ name: 'read', id: 'b1' }, null));
    act(() => app.openTab('shelf'));
    expect(app.route).toEqual({ name: 'read', id: 'b1' });
    expect(window.location.hash).toBe('#/read/b1');
    expect(app.library.tab).toBe('shelf');
    expect(keptNow().library?.tab).toBe('shelf');
  });

  it('gives back what was kept with a place', async () => {
    keepHere({ category: 'manga' });
    act(() => app.openTab('public'));
    keepHere({ category: 'books' });
    await back();
    expect(moves[moves.length - 1]).toEqual([PERSONAL, expect.objectContaining({ category: 'manga' })]);
  });
});
