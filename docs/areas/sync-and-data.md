# Sync and data

The database and its copies, how a library syncs, and the library on a device. Main folders: `server/src/db/`,
`server/src/mirror/`, `server/src/sync/`, `frontend/src/data/`.

The decision on the push: [ADR 0007](../adr/0007-sync-push-function.md).

## The database and its copies

- Supabase (Mumbai) is the only writer. The ThinkPad keeps a copy fed from `change_log` (`server/src/mirror/feed.ts`,
  fed tables in `FED_TABLES`, `server/src/db/schema.ts`).
- Each copy keeps its place in `feed_copies`; `change_log` is pruned to the slowest (`server/src/jobs/chores.ts`).
- Any server may have a read copy, any Postgres anywhere (`COPY_URL`, `server/src/mirror/copy.ts`): it migrates and
  feeds it (one feeder per copy, an advisory lock; a failed migration is tried again each minute, `runCopy`).
- A reload sends the copy 1 MB of rows at a time (`piecesOf`, `feed.ts`), and a connection lost while in use fails its
  query, never the process (`makePool`).
- Reads that may come from a copy use `c.var.read` (`server/src/db/reads.ts`); writes and a reader's own fresh writes
  go to the primary.

## Stored files

- Books, covers and voices' files are in R2, a row each in `blobs`, sent and fetched by signed links (`routes/files.ts`).
  The ThinkPad's worker keeps a copy of every one (`mirror/files.ts`) and puts back what R2 lost (`jobs/repair.ts`).
- R2 is free up to 10 GB. A comic (CBZ) nobody opened for 14 days is kept only on the ThinkPad (`blobs.away_since`) and
  goes back to R2 when a reader opens it (`blobs.wanted_at`): `jobs/comics.ts`, `lib/away.ts`,
  [ADR 0009](../adr/0009-old-comics-at-home.md).
- Anything that reads a file from R2 must mind `away_since`: a link asks for it back first (`askBack`), and the app
  waits (`linkOnceBack`, `data/sync.ts`). The ThinkPad's copy of such a comic is the only one, so nothing deletes it
  while a live row has its key (`stillUsed`, `mirror/files.ts`).

## Push and pull

- Sync hot paths: `POST /v1/sync/push` folds session validation and `read.put`, `time.put`, and simple `edit.put`
  (without `ai`) into one `sync_push_batch` PLpgSQL call (last written in `0056_series_marks.sql`, ADR 0007); other
  mutation types keep using the TypeScript transaction.
- `GET /v1/sync/pull` reads from `c.var.read` (`sync_meta` is fed via `0053_sync_meta_feed.sql`; `db/reads.ts` stays
  on primary until `mirror_state.fed` matches `FED` so a copy never serves a stale timeline before reload finishes)
  and falls back to primary if the library is missing or would require a `full` resync, so copy lag never causes a
  bogus reset.

## How far a reader has read

- How far a reader has really read (`reading_states.mark`) only goes forward, by one rule written twice:
  `shared/src/marks.ts` for the app, `mark_later` in SQL (`0056_series_marks.sql`) for both push paths, kept alike by
  `server/test/marks.test.ts`.
- A book goes by its share read. A manga series goes by its chapter and page (`placeInSeries`), never its share: a
  chapter that comes out makes the same place a smaller share. A series' mark left behind by that before 2026-12-22
  catches up as it's next opened (`outgrown`, `books/mark.ts`).
- Mark as finished on a series is a later reading (`finishedMark`).

## A new table, column or field

- Migrations only add (a table, a nullable column). Removals ship a release later.
- The server ships before the app, so an old tab may pull a new field and drop it. A new field on the pull: raise
  `FIELDS` (`frontend/src/data/sync.ts`), and every browser pulls its library once.
- A new table says how it comes back after a loss in `KEPT` (`server/src/db/kept.ts`), or a test fails; restoring:
  `infra/README.md`, Supabase is lost.

## Rules a change must keep

The whole of each: [holding-up.md](../holding-up.md).

- The library on this device: a failed read is never an empty library (`lib/store.ts`); the last places are kept as
  the page closes (`data/lastPlaces.ts`).
- Each sync call names the library the browser holds, and another one's session is refused (`checkHeld`, `openOwn`);
  an upload that's stuck waits while the rest go on (`waits`).
- A login merges a key library by the sync's rules (`lib/moveLibrary.ts`); a new column naming a library must be
  decided in `LIBRARY_COLUMNS` (a test fails otherwise).
- Cut text with `cutText` (`lib/cutText.ts`), never `slice`: half an emoji stops a sync.
- A request waits 15 s for a database at most (`REQUEST_MS`), a job uses `patient()` (`db/client.ts`); `database_away`
  moves the app to the next server.
- A new write that mustn't happen twice goes in `ONCE` (`lib/api.ts`) and through `once` on the server
  (`lib/once.ts`): the app sends a slow one to the next server too.
