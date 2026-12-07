/*
 * On a first visit the app's files load before its service worker (public/sw.js) is running, so it
 * keeps none of them, and downloaded chapters couldn't open offline until the next visit. Once the
 * worker takes over the page, the files already loaded are asked for again through it, which keeps
 * them; they mostly come from the browser's own cache.
 */

/** This build's own files among these addresses, each once. */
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
    out.add(url.href);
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
 * Once the worker first takes over this page (after it has loaded), and the browser is idle, has
 * the worker keep the files the page loaded without it.
 */
export function keepLoadedFiles(workers: ServiceWorkerContainer) {
  if (workers.controller) return;
  // The browser lists only 250 loads by default; covers and calls could push the app's files out.
  performance.setResourceTimingBufferSize?.(LISTED);
  const keep = () => {
    const names = performance.getEntriesByType('resource').map((e) => e.name);
    for (const url of ownFiles(names, location.origin)) {
      void fetch(url).catch(() => {});
    }
  };
  workers.addEventListener('controllerchange', () => whenIdle(keep), { once: true });
}
