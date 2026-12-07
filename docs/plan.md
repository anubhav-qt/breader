# Plan

## What it is

Breader is a reading app for books, manga, and voices, free to run on $0 hosting with one domain (`breader.site`).

## Who uses it

- Web readers opening books and manga with no sign-up (anonymous library key) or a signed-in account.
- Readers sharing libraries by key or publishing them to the Public feed.
- The owner monitoring health, AI marker runs, accounts, feedback, infra, and sources on `/admin.html`.

## First version

Breader is live in production on the ThinkPad behind a Cloudflare Tunnel (`api.breader.site`), with Supabase (Mumbai) as the single writer and Azure (`az1.breader.site`) plus GCP (`gcp.breader.site`) as standby and Americas JSON server. This milestone delivers five verified scalability optimizations, implemented and tested one by one in order:

1. Collapse `POST /v1/sync/push` from about 12 Mumbai database trips to 1 trip for hot-path reading saves.
2. Edge-cache shared Browse, search, series, and chapter JSON on Cloudflare (`api.breader.site`).
3. Run 4 Breader API copies on the ThinkPad with shared Redis coordination, engine-owned scheduling, direct-disk shared cache, and CPU priority over Paribelle.
4. Serve `GET /v1/sync/pull` from the local Postgres read copy (`c.var.read`) with safe primary fallback.
5. Replace the linear scan in `NameIndex` (`server/src/manga/names.ts`) with a Unicode-safe compressed Radix Trie.

## Decisions

- Hot-path sync push in Postgres: fold session checks and `read.put`, `time.put`, and simple `edit.put` (without `ai`) into one PLpgSQL function (`sync_push_batch`) so reading saves take 1 Mumbai round trip; batches containing other mutation types keep using the existing TypeScript transaction. See [ADR 0007](adr/0007-sync-push-function.md).
- Edge-caching shared catalog JSON (extends [ADR 0001](adr/0001-four-servers.md)): add read-only manga catalog JSON paths to `shared/src/public.ts` (excluding `/v1/manga/lists/:tracker/:user` and `/v1/manga/search`), switch `Cache-Control` to `public, max-age=...`, narrow `isMedia` in `server/src/lib/media.ts` so `JSON_ONLY` servers only redirect media files, and document the updated Cloudflare Cache Rule in `infra/README.md`.
- Rough or stale catalog answers on Cloudflare: when a cached manga answer is `@unasked` (not yet checked by the AI model) or past TTL and refreshing in the background, send `public, max-age=15` so traffic spikes stay shielded while the fresh checked answer finishes.
- Four API copies with shared Redis coordination: promote `infra/load/cluster.mjs` to `server/src/cluster.ts` behind `API_COPIES` (default `1`, ThinkPad `4`). Back `server/src/manga/pace.ts`, `server/src/lib/http.ts` rate limits, `server/src/panels/seats.ts`, and `readerAsked()` timestamps with Redis when `REDIS_URL` is set (keeping in-memory fallback for `light` servers). Run background chores on copy 0 only, and have copies 1 to 3 tail `walk/shelf.jsonl` for new walk rows. See [ADR 0008](adr/0008-multi-copy-api.md).
- Engine slot scheduling moved into the engine service: move `Scheduler` ownership into `server/src/engine/serve.ts` so all 4 API copies submit jobs and the engine queues and assigns its own worker slots. API copies keep multi-host selection and `ENGINE_FALLBACK_URLS` fallback. See [ADR 0008](adr/0008-multi-copy-api.md).
- Shared disk cache and archive across copies: all copies read and write straight to disk using atomic temp-file renames (no stale in-memory miss when another copy writes a file), and only copy 0 runs periodic size scans and oldest-first cleanup to stay under budget. See [ADR 0008](adr/0008-multi-copy-api.md).
- ThinkPad CPU priority over Paribelle: in `infra/compose.yml`, set `api` to `API_COPIES=4`, `cpus: 4.5`, `cpu_shares: 1536`, and `engine` to `ENGINE_WORKERS=6`, `cpus: 6`, `cpu_shares: 1536`. In `/Users/anubhav/anubhav/pom/infra/compose.yml`, set `cpu_shares: 512` on Paribelle services and keep `RENDER_CPUS` default at `3`. See [ADR 0008](adr/0008-multi-copy-api.md).
- Sync pull from the local read copy (extends [ADR 0001](adr/0001-four-servers.md)): add `version` and change-log triggers to `sync_meta` and register `sync_meta: ['id']` in `FED_TABLES`. Serve `GET /v1/sync/pull` from `c.var.read.db`; if the read comes from a copy and the library row is missing or `since > rev`, fall back to primary so copy lag never triggers a false `full: true` reset.
- Name search Radix Trie: replace the linear scan in `NameIndex` (`server/src/manga/names.ts`) with a compressed Radix Trie using `Map` child edges (full Unicode support), an exact-prefix fast path for queries up to 3 characters (`slack === 0`), a pruned first-letter-matched Damerau-Levenshtein walk with depth-reused row buffers for queries of 4 or more characters, and clean edge detachment when `add()` updates an existing id.
- Repo rules and todo tracking: keep the project's rules in `CLAUDE.md` leading, import non-clashing kickoff rules via `AGENTS.md`, and keep `TODO.md` as the single list for small tasks and later work.

## Not now

- Porting non-hot-path sync mutations (`book.put`, `book.files`, `book.remove`, `book.restore`, `voice.*`, `tracker.*`, `settings.put`, and `edit.put` with `ai`) into PLpgSQL.
- Lowering Paribelle's `RENDER_CPUS` default below `3`.
- Storing the page-cache or archive file index inside Redis (keeps Redis's 1 GB LRU free for API answers).
- Edge-caching user-specific tracker lists (`/v1/manga/lists/:tracker/:user`) or streamed search (`/v1/manga/search`).
