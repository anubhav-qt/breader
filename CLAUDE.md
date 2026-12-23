# Breader

A reading app: books, manga, voices. Free to run ($0 hosting, one domain).

## Layout

- `frontend/` the app (React, Vite). Served from Cloudflare Pages.
- `server/` the API, the worker and the engine (Hono, Postgres via drizzle). One image, many roles.
- `shared/` types and zod schemas used by both.
- `ai/` the AI marker, panel model, voices tooling.
- `infra/` compose files, `ship.sh`, `update.sh`, and `README.md`: how production runs.
- `docs/` everything else, listed in `docs/README.md`.

## Working on something? Read its file in docs/areas/ first

- `servers.md`: the ThinkPad, Azure, GCP, AWS, how the app picks a server, images, addresses from outside.
- `sync-and-data.md`: the database and its copies, stored files, push and pull, how far a reader has read, new tables and fields.
- `manga-search.md`: Browse's search, a series' kind, which copies are one series, the catalogue's routes.
- `manga-reading.md`: the walk, the best copy, a copy that's down, Coloured, pages in R2, downloads.
- `manga-sources.md`: readers' own sources, the store, trials, daily checks, the Sources picker.
- `reader.md`: opening a book, PDFs (`docs/pdf-reading.md`), loaders, the notes over the page, keyboard shortcuts.
- `voices-and-panels.md`: reading aloud, a book's language, the engine, the voice eval, audiobooks, panels.
- `library.md`: Recent's heroes, the shelves, covers, 18+.
- `shared-and-public.md`: shared libraries, the public feed, copies and asks, Add to.
- `ai-marker.md`: marks, cast, music, notes, which model is asked, the marker's health.
- `admin.md`: the owner's page, Infra, readers' feedback.
- `trackers.md`: AniList, MyAnimeList and MangaBaka, import and sync.
- `app.md`: offline, errors, addresses, touch, toasts, crawlers, translation, the guide, What's new.
- `testing.md`: the test stack, browser tests, golden sets, load tests.

Short paths there start at `frontend/`, `frontend/src/`, its `features/` or `features/reader/`, `server/src/` or `ai/tools/`.

What keeps books safe when something fails: `docs/holding-up.md`. What to do when it does: `docs/runbook.md`.

## Rules everywhere

- Tests run from the Docker test stack, not this checkout (`testing.md`).
- Every feature a reader can use gets a line in the guide (`frontend/src/features/guide/list.ts`), a new one with `since`.
- What's new notes (`frontend/src/features/news/notes.ts`): ask the owner for every single line; never decide alone.
- Migrations only add (a table, a nullable column). Removals ship a release later. A new table goes in `KEPT` (`server/src/db/kept.ts`).
- A new field on the pull: raise `FIELDS` (`frontend/src/data/sync.ts`), as the server ships before the app.
- Readers translate the app: text in JSX sits alone in its element as one string (`app.md`, Translation).
- Cut text with `cutText` (`lib/cutText.ts`), never `slice`.
- A new write that mustn't happen twice goes in `ONCE` (`lib/api.ts`) and through `once` on the server.
- A new outside host the app asks goes in `frontend/scripts/siteHeaders.ts`.
- A change to the reader, sync or login runs `npm run test:browser`; one to a prompt or a model runs its golden set.
- Never print `infra/.env` or any secret.

## Keeping this true

- A change updates its area's file, `infra/README.md` and the ADRs in the same commit.
- This file changes only when the map or a rule everywhere does, and stays under 5,000 bytes (`wc -c CLAUDE.md`).
- A new area file gets a line here and in `docs/README.md`.

@AGENTS.md
