import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepApp, ownFiles } from './keepLoaded';

const HOME = 'https://breader.site';

describe('ownFiles', () => {
  it('keeps this build’s files, each once', () => {
    const names = [`${HOME}/assets/main-1.js`, `${HOME}/assets/Reader-2.js`, `${HOME}/assets/main-1.js`];
    expect(ownFiles(names, HOME)).toEqual(['/assets/main-1.js', '/assets/Reader-2.js']);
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

/** A worker container, with the worker running the page now, if any. */
function workers(controller: { postMessage: (m: unknown) => void } | null) {
  return Object.assign(new EventTarget(), { controller }) as unknown as ServiceWorkerContainer;
}

describe('keepApp', () => {
  const listed = vi.fn();
  let page: EventTarget;

  beforeEach(() => {
    vi.useFakeTimers();
    page = new EventTarget();
    const names = [`${HOME}/assets/Reader-2.js`, 'https://fonts.gstatic.com/a.woff2'];
    vi.stubGlobal('window', page);
    vi.stubGlobal('location', { origin: HOME });
    vi.stubGlobal('performance', { getEntriesByType: () => names.map((name) => ({ name })), setResourceTimingBufferSize: listed });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('has the browser list more loads than its 250 at first, so no app file is left out', () => {
    keepApp(workers(null));
    expect(listed).toHaveBeenCalledWith(2000);
  });

  it('asks the worker once the page has loaded and is idle, not before', () => {
    const worker = { postMessage: vi.fn() };
    keepApp(workers(worker));
    vi.runAllTimers();
    expect(worker.postMessage).not.toHaveBeenCalled();
    page.dispatchEvent(new Event('load'));
    expect(worker.postMessage).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(worker.postMessage.mock.calls).toEqual([[{ keep: ['/assets/Reader-2.js'] }]]);
  });

  it('asks a worker that takes over, a first visit’s or a new release’s', () => {
    const container = workers(null);
    keepApp(container);
    page.dispatchEvent(new Event('load'));
    vi.runAllTimers();
    const worker = { postMessage: vi.fn() };
    Object.assign(container, { controller: worker });
    container.dispatchEvent(new Event('controllerchange'));
    expect(worker.postMessage).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(worker.postMessage.mock.calls).toEqual([[{ keep: ['/assets/Reader-2.js'] }]]);
  });
});
