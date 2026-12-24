# The app

What the whole app does wherever the reader is: offline, addresses, errors, first visits, crawlers, translation, the
guide and What's new. Main folders: `frontend/src/lib/`, `frontend/public/`, `frontend/src/features/guide/`,
`frontend/src/features/news/`.

Picking a server: [servers.md](servers.md). Keys and loaders: [reader.md](reader.md).

## Offline and new builds

- The app opens from the copy kept in the browser, at once, offline too (`public/sw.js`, built app only): waiting on a
  just unlocked phone's dead connection was a white screen. The network's page is fetched behind it, so a new build opens
  the next time. A build is kept whole: a new one takes over once all its files are here (`scripts/appFiles.ts`,
  `lib/keepLoaded.ts`), and until then the network is asked first.
- A piece of the app that fails to load (an old build's file, a dropped connection) reloads the page, once a minute at
  most, and only then goes to Sentry (`frontend/src/lib/stale-build.ts`). The styles a page
  starts with reload it too, the admin page's as well.

Chapters kept to read offline: [manga-reading.md](manga-reading.md).

## Errors

- Sentry never gets noise (`frontend/src/lib/noise.ts`: Outlook's link checker, Safari's "Load failed"), what fails
  while a page reloads onto a new build, or a lost database connection, which retries by itself
  (`server/src/lib/lostConnection.ts`; a crash is still sent).
- An OK answer that isn't JSON counts as offline (`api.ts`).
- A dialog or page of its own goes in a `Piece` (`components/Boundary.tsx`), loaded late with `lazyPiece`: broken, it
  closes alone.

## Places

- Places: each has an address (`lib/route.ts`, `lib/useRoute.ts`): `#/shared`, `#/public`, `#/public/<short id>`,
  `#/browse`, `#/manga/<id>`, `#/read/<id>`; Personal has none. Back steps through them, and each history entry keeps
  the shelf it was on (`Kept`).
- A reload keeps the library Shared shows, for that tab alone (`data/shownLibrary.ts`); a new tab opens at the
  default.

## Touch and toasts

- Small buttons under a finger are grown to 44px, unseen, in `styles/touch.css`: a new small button goes in its list.
- An iPhone zooms the page into a field under 16px and leaves it there. One rule in `styles/global.css` keeps every
  field at 16px or more under a finger; one drawn bigger says how big in `--field`. `e2e/tests/touch.spec.ts` checks.
- No toast says what the reader can already see; toasts are for errors, Undo and what's hidden (a copied key).

## A first visit (in progress)

- New reader audit: `docs/new-reader-audit.md`, what a fresh visit finds, what's fixed, how to test one.
- A reader's first key is made quietly (`makeKey`); one tip, once and even with tips off (`keep-books`, App.tsx,
  `always` in `features/guide/hints.ts`), offers Show key and Log in to a logged-out reader with books.

## Crawlers

- Search and screen readers: `index.html` carries the empty library's words for crawlers that run no script, hidden
  where scripts run so readers never see them flash (kept equal to `features/guide/cards.ts` by
  `src/findable.test.ts`), plus the description, canonical and link-preview tags (the wide `public/og.png`, 1200x630).
- `public/404.html`, `robots.txt`, `sitemap.xml`: `infra/README.md`, Cloudflare Pages.

## Hosts the app asks

- A new outside host the app asks goes in `frontend/scripts/siteHeaders.ts` (the build's security policy), or the
  browser blocks it.

The whole of it: [holding-up.md](../holding-up.md), What a page may reach.

## Translation

- Readers translate the app in their browser. Text in JSX sits alone in its element as one string (`<span>Save</span>`
  beside an icon, `` {`Pages:
  ${n}`} ``), slots beside other things take `Elements` (`lib/elements.ts`); `src/translatable.test.ts` checks it.
- `lib/translators.ts` keeps the app up if a translator moves a node anyway, and reports each place once.
- Book text is `translate="no"`.

## The guide and What's new

- Every feature a reader can use goes in the guide (`frontend/src/features/guide/list.ts`): a line on what it does and
  where it is. A new one gets `since` (its day), so readers from before see it as New.
- What's new notes (`frontend/src/features/news/notes.ts`): ask the owner for every single line before adding it;
  never decide alone. Shown once in a dialog, once only for an account, an address and a device
  (`server/src/routes/news.ts`). Notes up to `QUIET_THROUGH` show to no one.
- A note's `demo` adds See how, its video (`guide/Demo.tsx`); `shortcuts` has one but no start-page card.
