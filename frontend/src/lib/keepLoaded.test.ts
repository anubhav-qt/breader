import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepLoadedFiles, ownFiles } from './keepLoaded';

const HOME = 'https://breader.site';

describe('ownFiles', () => {
  it('keeps this build’s files, each once', () => {
    const names = [`${HOME}/assets/main-1.js`, `${HOME}/assets/Reader-2.js`, `${HOME}/assets/main-1.js`];
    expect(ownFiles(names, HOME)).toEqual([`${HOME}/assets/main-1.js`, `${HOME}/assets/Reader-2.js`]);
  });

  it('leaves out other sites, the server, pages and odd names', () => {
    const names = [
      'https://fonts.gstatic.com/assets/a.woff2',
      'https://api.breader.site/assets/x.js',
      `${HOME}/`,
      `${HOME}/icon-192.png`,
      `${HOME}/voices/a.onnx`,
      'not an address',
      '',
    ];
    expect(ownFiles(names, HOME)).toEqual([]);
  });

  it('is nothing with nothing loaded', () => {
    expect(ownFiles([], HOME)).toEqual([]);
  });
});

/** A worker container that takes over the page when told. */
function workers(controller: object | null) {
  const target = new EventTarget();
  return Object.assign(target, { controller }) as unknown as ServiceWorkerContainer;
}

describe('keepLoadedFiles', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function loaded(names: string[]) {
    vi.stubGlobal('location', { origin: HOME });
    vi.stubGlobal('performance', { getEntriesByType: () => names.map((name) => ({ name })), setResourceTimingBufferSize: listed });
    const fetch = vi.fn(async () => new Response(''));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }
  const listed = vi.fn();

  it('has the browser list more loads than its 250 at first, so no app file is left out', () => {
    loaded([]);
    listed.mockClear();
    keepLoadedFiles(workers(null));
    expect(listed).toHaveBeenCalledWith(2000);
  });

  it('asks for the loaded files again once the worker takes over and the browser is idle, and only once', () => {
    vi.useFakeTimers();
    const fetch = loaded([`${HOME}/assets/Reader-2.js`, 'https://fonts.gstatic.com/a.woff2']);
    const w = workers(null);
    keepLoadedFiles(w);
    vi.runAllTimers();
    expect(fetch).not.toHaveBeenCalled();
    w.dispatchEvent(new Event('controllerchange'));
    expect(fetch).not.toHaveBeenCalled();
    vi.runAllTimers();
    w.dispatchEvent(new Event('controllerchange'));
    vi.runAllTimers();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(`${HOME}/assets/Reader-2.js`);
  });

  it('asks for nothing when the worker already runs the page', () => {
    vi.useFakeTimers();
    const fetch = loaded([`${HOME}/assets/Reader-2.js`]);
    const w = workers({});
    keepLoadedFiles(w);
    w.dispatchEvent(new Event('controllerchange'));
    vi.runAllTimers();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('never throws when a file can’t be fetched', async () => {
    vi.useFakeTimers();
    const fetch = loaded([`${HOME}/assets/Reader-2.js`]);
    fetch.mockRejectedValue(new Error('offline'));
    const w = workers(null);
    keepLoadedFiles(w);
    w.dispatchEvent(new Event('controllerchange'));
    expect(() => vi.runAllTimers()).not.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
    await Promise.resolve();
  });
});
