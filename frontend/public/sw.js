/*
 * Breader's service worker: the app itself kept in this browser, so it opens with no connection,
 * and from a phone's Home Screen like any app. The page is asked of the network first, and the
 * copy kept when it can't be reached or is slow; the files it's built from have a new name each
 * build, so they're kept as they come and never asked again. Books, manga and the server's answers
 * aren't the worker's: the app keeps what it reads offline itself (books/kept.ts), and the server is
 * another site.
 *
 * The app is kept a whole build at a time. A new page waits in NEXT while its files come, the pieces
 * loaded on demand too (its list names them all, scripts/appFiles.ts), and only then takes the kept
 * page's place. Until then the old page opens offline, with its old files.
 */

/** The pages that open offline. */
const SHELL = 'breader-shell-v1';
/** The newest app page seen, until its files are here. */
const NEXT = 'breader-next-v1';
const FILES = 'breader-files-v1';
const FONTS = 'breader-fonts-v1';
/** A build's files are let go once they've gone this long unasked, the builds after it having their own. */
const STALE_MS = 30 * 24 * 3_600_000;
/** When each file was last asked for, kept beside it. */
const ASKED = 'x-breader-asked';
/** The app's own page. */
const APP = '/';
/** How long a page may take to come before the kept one opens. */
const SLOW_MS = 3000;
/** Room left alone for the reader's books and chapters: with less, nothing is fetched ahead. */
const ROOM = 50_000_000;

self.addEventListener('install', (e) => {
  const next = caches.open(NEXT).then((c) => c.addAll([APP]));
  const icons = caches.open(SHELL).then((c) => c.addAll(['/manifest.webmanifest', '/favicon.svg', '/icon-192.png']));
  e.waitUntil(Promise.all([next, icons]).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  const mine = new Set([SHELL, NEXT, FILES, FONTS]);
  e.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith('breader-') && !mine.has(n)).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

/** A response with when a page last asked for it, so files long unasked can go. */
async function stamped(res, asked) {
  const headers = new Headers(res.headers);
  headers.set(ASKED, String(asked));
  return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers });
}

/**
 * Whether an answer is the file asked for. A file a past build had may answer with the app's page
 * once a new one is out: kept, it would stand in for that file for good.
 */
function isFile(res) {
  const isPage = (res.headers.get('content-type') ?? '').includes('text/html');
  return res.ok && !isPage;
}

/** The files of a build its page names: what it needs to start, and its list. */
const namedIn = (html) => [...new Set(html.match(/\/assets\/[\w.-]+/g))];

/** Every file of a page's build, from its list, or null when the list isn't here. */
async function listedIn(html) {
  const list = namedIn(html).find((path) => /\/files-[\w-]+\.json$/.test(path));
  if (!list) return null;
  const kept = await (await caches.open(FILES)).match(list);
  return kept ? kept.json() : null;
}

/** Every file kept, by its path. */
async function keptFiles() {
  const requests = await (await caches.open(FILES)).keys();
  return requests.map((req) => new URL(req.url).pathname);
}

/** Those of these files that aren't kept. */
async function missingOf(paths) {
  const kept = await keptFiles();
  return paths.filter((path) => !kept.includes(path));
}

/** Fetches and keeps the ones missing, one at a time, so they're never in the way of what the reader does. */
async function fetchMissing(paths, asked) {
  const c = await caches.open(FILES);
  for (const path of await missingOf(paths)) {
    const res = await fetch(path, { priority: 'low' });
    if (isFile(res)) await c.put(path, await stamped(res, asked));
  }
}

/** Whether files may be fetched before they're asked for: not where data is saved, or little room is left. */
async function mayFetchAhead() {
  if (self.navigator.connection?.saveData) return false;
  const { quota, usage } = (await self.navigator.storage?.estimate?.()) ?? {};
  return !quota || quota - usage > ROOM;
}

/** A page kept, as text. */
async function keptText(cache) {
  const kept = await (await caches.open(cache)).match(APP);
  return kept ? kept.text() : null;
}

/** A file's name without its build's part: Reader-BtGchhVc.js is Reader.js. */
const plainName = (path) => path.replace(/-[\w-]{8}(?=\.\w+$)/, '');

/** Whether a new page opens all the old one does: it has the files it starts with, and each piece the old one has here. */
async function isReady(html, old) {
  if ((await missingOf(namedIn(html))).length > 0) return false;
  if (!old) return true;
  const kept = await keptFiles();
  const oldFiles = await listedIn(old);
  // A page from before the lists may use any file kept.
  const had = oldFiles ? kept.filter((path) => oldFiles.includes(path)) : kept;
  const hadNames = new Set(had.map(plainName));
  const missing = await missingOf((await listedIn(html)) ?? []);
  return !missing.some((path) => hadNames.has(plainName(path)));
}

/** Lets go of files no page has asked for in a long while, but for the kept page's and those of the one coming. */
async function sweep() {
  const needed = new Set();
  for (const html of [await keptText(SHELL), await keptText(NEXT)]) {
    if (!html) continue;
    for (const path of namedIn(html)) needed.add(path);
    for (const path of (await listedIn(html)) ?? []) needed.add(path);
  }
  const c = await caches.open(FILES);
  const now = Date.now();
  for (const req of await c.keys()) {
    if (needed.has(new URL(req.url).pathname)) continue;
    const res = await c.match(req);
    const asked = Number(res?.headers.get(ASKED) ?? 0);
    if (now - asked > STALE_MS) await c.delete(req);
  }
}

/**
 * Keeps the newest page's files, those the page open now has loaded with them, and then the page.
 * Cut off anywhere, it goes on from there the next time.
 */
async function keepNewest(loaded) {
  const old = await keptText(SHELL);
  const html = (await keptText(NEXT)) ?? old;
  if (!html) return;
  try {
    await fetchMissing([...namedIn(html), ...loaded], Date.now());
    // Never asked for yet, so they go with their build unless a page uses them.
    if (await mayFetchAhead()) await fetchMissing((await listedIn(html)) ?? [], 0);
  } catch {
    // The connection is gone, or there's no room: what came is kept.
  }
  if (html !== old && (await isReady(html, old))) {
    const next = await (await caches.open(NEXT)).match(APP);
    await (await caches.open(SHELL)).put(APP, next);
  }
  await sweep();
}

/** One at a time, whichever tabs ask. */
let last = Promise.resolve();
function keepInTurn(loaded) {
  last = last.then(() => keepNewest(loaded)).catch(() => {});
  return last;
}

/** The app's page kept here, once the network has had its time, if the files it starts with are here too. */
async function keptOnceSlow() {
  await new Promise((done) => setTimeout(done, SLOW_MS));
  const html = await keptText(SHELL);
  if (!html || (await missingOf(namedIn(html))).length > 0) return null;
  return (await caches.open(SHELL)).match(APP);
}

/** A page: the network's, or the kept one when it can't be reached or is slow (the app's, for one never kept). */
async function openPage(coming, at) {
  try {
    const first = at === APP ? await Promise.race([coming, keptOnceSlow()]) : null;
    return first ?? (await coming);
  } catch {
    const c = await caches.open(SHELL);
    const kept = (await c.match(at)) ?? (await c.match(APP));
    if (kept) return kept;
    throw new Error('offline');
  }
}

/** Keeps a page that came for next time. The app's waits for its files, fetched once the page is idle (lib/keepLoaded.ts). */
async function keepPage(coming, copy, opened, at) {
  const res = await copy;
  if (!res.ok) return;
  if (at !== APP) return (await caches.open(SHELL)).put(at, res);
  await (await caches.open(NEXT)).put(APP, res);
  // It came too late to open, and the old page may have said it's idle already.
  if ((await opened) !== (await coming)) await keepInTurn([]);
}

function page(e) {
  const at = new URL(e.request.url).pathname;
  const coming = fetch(e.request);
  // Copied before the browser starts reading it.
  const copy = coming.then((res) => res.clone());
  const opened = openPage(coming, at);
  e.respondWith(opened);
  e.waitUntil(keepPage(coming, copy, opened, at).catch(() => {}));
}

/** A build's file, whose name changes when it does: kept, it's never asked for again. */
async function file(req, cache) {
  const c = await caches.open(cache);
  // By its name alone: a server may say its answers vary by who asks (Vary: Origin), and a file fetched ahead was asked for by the worker.
  const kept = await c.match(req, { ignoreVary: true });
  if (kept) {
    // Stamped again now and then, so it isn't swept while it's still used.
    const asked = Number(kept.headers.get(ASKED) ?? 0);
    if (Date.now() - asked > STALE_MS / 4) void stamped(kept.clone(), Date.now()).then((r) => c.put(req, r)).catch(() => {});
    return kept;
  }
  const res = await fetch(req);
  try {
    if (res.type === 'opaque') await c.put(req, res.clone());
    else if (isFile(res)) await c.put(req, await stamped(res.clone(), Date.now()));
  } catch {
    // No room to keep it: the page still gets it.
  }
  return res;
}

/** The rest of the app's own small files (icons, the manifest): the network's, the kept copy offline. */
async function fresh(req) {
  const c = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    // The typefaces' stylesheet comes from another site, sealed.
    if (res.ok || res.type === 'opaque') await c.put(req, res.clone());
    return res;
  } catch {
    const kept = await c.match(req);
    if (kept) return kept;
    throw new Error('offline');
  }
}

/** The page has loaded these files and is idle (lib/keepLoaded.ts). */
self.addEventListener('message', (e) => {
  if (Array.isArray(e.data?.keep)) e.waitUntil(keepInTurn(e.data.keep));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate') return page(e);
    if (url.pathname.startsWith('/assets/')) return e.respondWith(file(req, FILES));
    if (/^\/(manifest\.webmanifest|favicon\.svg|icon-[\w-]+\.png|apple-touch-icon\.png)$/.test(url.pathname)) return e.respondWith(fresh(req));
    return;
  }
  // The typefaces, whose files are named for what's in them too.
  if (url.origin === 'https://fonts.gstatic.com') return e.respondWith(file(req, FONTS));
  if (url.origin === 'https://fonts.googleapis.com') return e.respondWith(fresh(req));
});
