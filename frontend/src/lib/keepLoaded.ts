/*
 * The app opens with no connection because its service worker (public/sw.js) keeps a whole build of
 * it. The worker fetches the pieces no one has opened yet only once the page says it's idle, so they
 * never slow the app opening. The page tells it what it loaded too: on a first visit that was before
 * the worker was running, so it kept none of it.
 */

/** This build's own files among these addresses, each once, by their paths. */
export function ownFiles(names: string[], origin: string): string[] {
  const out = new Set<string>();
  for (const name of names) {
    let url: URL;
    try {
      url = new URL(name);
    } catch {
      continue;
    }
    if (url.origin !== origin) continue;
    if (!url.pathname.startsWith('/assets/')) continue;
    out.add(url.pathname);
  }
  return [...out];
}

/** How many loads the browser lists, enough for a first visit's covers and calls with the app's files. */
const LISTED = 2000;

/** Runs this once the browser has nothing else to do, so it never slows the app opening. */
function whenIdle(run: () => void) {
  // Safari has no requestIdleCallback.
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 10_000 });
  else setTimeout(run, 3000);
}

/**
 * Once the page has loaded and the browser is idle, has the worker keep the app, and again when a
 * worker takes over: the first one, or a new release's.
 */
export function keepApp(workers: ServiceWorkerContainer) {
  // The browser lists only 250 loads by default; covers and calls could push the app's files out.
  performance.setResourceTimingBufferSize?.(LISTED);
  const keep = () => {
    const names = performance.getEntriesByType('resource').map((e) => e.name);
    workers.controller?.postMessage({ keep: ownFiles(names, location.origin) });
  };
  window.addEventListener('load', () => whenIdle(keep));
  workers.addEventListener('controllerchange', () => whenIdle(keep));
}
