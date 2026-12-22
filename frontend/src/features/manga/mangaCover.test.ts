// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* A cover whose site won't send it: the next site's is shown, and the title once none will come. */

vi.mock('../../lib/api', () => ({ nextMangaServer: async () => null }));
const { MangaCover } = await import('./MangaCover');
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

let host: HTMLDivElement;
let root: Root;

const fail = () => act(async () => { host.querySelector('img')!.dispatchEvent(new Event('error')); });
const src = () => host.querySelector('img')?.getAttribute('src');

describe('a series’ cover', () => {
  beforeEach(() => {
    host = document.createElement('div');
    root = createRoot(host);
  });
  afterEach(() => act(async () => root.unmount()));

  it('goes on to each other site’s in turn, then shows the title', async () => {
    await act(async () => root.render(createElement(MangaCover, { title: 'Quiet Blade', src: '/a', srcSet: '/a 256w', others: ['/b', '/c'] })));
    expect(src()).toBe('/a');
    await fail();
    expect(src()).toBe('/b');
    expect(host.querySelector('img')!.hasAttribute('srcset')).toBe(false);
    await fail();
    expect(src()).toBe('/c');
    await fail();
    expect(host.textContent).toBe('Quiet Blade');
  });

  it('shows another site’s when its own has none', async () => {
    await act(async () => root.render(createElement(MangaCover, { title: 'Quiet Blade', src: null, others: ['/b'] })));
    expect(src()).toBe('/b');
  });
});
