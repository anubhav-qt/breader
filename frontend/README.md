# Breader's app

React 19, Vite 6 and TypeScript, built into plain files that Cloudflare Pages serves. How the whole of Breader fits together: `../CLAUDE.md`.
How to help: `../.github/CONTRIBUTING.md`.

```sh
npm install                   # at the repository's root: the app, the server and what they share
npm run web                   # http://localhost:5173, reloading as you edit
npm run stack                 # the local server, for syncing, accounts, manga search and sharing (Docker)
npm test -w frontend          # unit tests
npm run lint -w frontend
npm run build -w frontend     # the type check, then the build into dist/
npm run test:browser          # a reader's journeys in a real browser (e2e/)
```

With no server the app still works: books, places and settings live in the browser (IndexedDB, `src/lib/store.ts`), and the server keeps a
copy of them for the reader's other devices (`src/data/sync.ts`).

## Where things are

```
index.html             the app's page; admin.html the owner's; anilist, mal and mangabaka.html a tracker login's way back
public/                the service worker (sw.js), icons, the privacy page, sample books, the voices' samples
scripts/               build steps (voice files, the panel model, the list of files kept offline) and the scripts behind THIRD_PARTY.md and docs/api.md
src/
  App.tsx              the pages, opening a book, drops, dialogs
  books/               reading each kind of file (EPUB, PDF, text, Markdown, CBZ), cleaning it, places in it
  data/                the library on this device, sync, shared libraries
  features/gallery/    the library: Recent, shelves, cover cards, a book's menu
  features/reader/     the reader: words, PDF and manga; reading aloud (voice/), panels, its bar and boxes (chrome/)
  features/manga/      Browse, a series' page, sources, chapters kept offline
  features/shared/     shared libraries and Public
  features/lists/      importing from and syncing with AniList, MyAnimeList and MangaBaka
  features/audiobook/  audiobooks, made on the device
  features/            the rest by name: account, add, ai, design, feedback, guide, keys, news
  admin/               the owner's page
  components/          what more than one place uses: look here before making a new one
  lib/                 the API and which server to ask, storage, routes, small helpers
  styles/              colours and sizes (tokens.css), fonts
```

Tests sit beside what they test (`*.test.ts`).

## Working on it

- In development a small bar at the bottom left swaps the library for a made-up one (empty, 1 book, 50 books and so on), forces light or
  dark, and clears this browser's Breader. It's in the address too: `?preview=many&theme=dark`.
- `/admin.html?demo` is the owner's page on a pretend server.
- Which servers a build asks is set as it's built: the `VITE_` names, in `../infra/README.md`.
