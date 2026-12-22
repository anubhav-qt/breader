# 0007: Hot-path sync push in one Postgres function

Date: 2026-12-07
Status: accepted, built (c7482df) and live

## Context

Every reading-place save (`POST /v1/sync/push`) currently runs about 12 sequential round trips over the WAN from the ThinkPad to the primary Postgres database in Mumbai (Supabase free Nano, 15 default pooled concurrent queries): 1 session lookup on `libraries`, plus `BEGIN`, `SELECT ... FOR UPDATE`, `sync_clients` insert and select, savepoint per mutation, up to 3 statements for `read.put` (upsert plus monotonic `words_read` and `mark` updates), library `rev` update, `sync_clients` update, `sync_meta` timeline lookup, and `COMMIT`. Holding a pooled connection open across that many WAN trips caps write throughput and slows every save.

## Decision

Add a PLpgSQL function `sync_push_batch(library_id, session_epoch, client_id, mutations_jsonb)` via an additive Drizzle migration.

- Validate the library session (`id`, `retired_at IS NULL`, `key_enabled = true`, `key_epoch = session_epoch`) on the locked `libraries` row inside the function, and refresh `last_active_at` once a day when stale. If auth fails, return an auth-error status so the API clears the session cookie and answers 401.
- Handle hot-path batches containing only `read.put`, `time.put`, and `edit.put` without `ai` in that single round trip. Merge `read.put`'s main fields, monotonic `words_read`, and monotonic `mark` into one `INSERT ... ON CONFLICT DO UPDATE` statement.
- Upsert `sync_clients` in one statement and keep per-mutation `BEGIN ... EXCEPTION` blocks so one permanently bad change goes into `rejected` without aborting valid changes in the same batch.
- Keep `noteWrite` (`brdr_wrote` cookie) unchanged after commit.
- Route any batch containing other mutation types (`book.put`, `book.files`, `book.remove`, `book.restore`, `voice.*`, `tracker.*`, `settings.put`, or `edit.put` with `ai`) through the existing TypeScript transaction path unchanged, preserving `spreadAi` and `bookFiles.poke()`.

## Other options

- Port every mutation type into PLpgSQL: rejected because blob share locks (`checkFile`), AI switch settling (`settleAi`), voice pack rules, and tracker series checks are infrequent and much clearer and safer to maintain in TypeScript.
- Keep everything in TypeScript and only merge `read.put` and `sync_clients` SQL: rejected because it still leaves about 6 to 7 sequential WAN trips per save to Mumbai instead of 1.
- Check the session against the local read copy first, then call Postgres in Mumbai: rejected because folding the check into the `FOR UPDATE` row lock saves a trip and keeps instant session revocation on writes.

## Result

- Easier: reading saves drop from about 12 Mumbai round trips to 1, freeing pooled connections under high reader concurrency while keeping instant key revocation.
- Harder: `read.put`, `time.put`, and simple `edit.put` rules live in both PLpgSQL (via migration) and TypeScript (`server/src/sync/apply.ts` for mixed batches), so schema changes to those tables must update both and pass parity tests.
- Since 2026-12-22 which mark is later is one SQL function, `mark_later` (`0056_series_marks.sql`), that both paths call. A manga series goes by its chapter, not its share. The app's copy of the rule is `shared/src/marks.ts`; `server/test/marks.test.ts` keeps the two alike.
