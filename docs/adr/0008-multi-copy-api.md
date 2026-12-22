# 0008: Four clustered API copies with shared coordination

Date: 2026-12-07
Status: accepted, built (3b404ba) and live

## Context

In production (`infra/compose.yml`), Breader's API runs as one Node process pinned to a single main thread. Load tests (`docs/load-tests.md`) showed 1 copy saturating 1 CPU core near 1,200 readers, while 4 clustered copies handled 2,100 readers at 72 ms p95 (1.08 GB total RAM). Running multiple copies safely in production was blocked by per-process memory state: outgoing manga site pacing, HTTP rate limits, panel seats, disk cache and archive indexes, duplicated background jobs, and per-copy engine worker schedulers. The ThinkPad (8 Zen 3 cores, 16 threads) also runs Paribelle (`pom/infra/compose.yml`), with Breader as higher priority.

## Decision

- Promote `infra/load/cluster.mjs` into `server/src/cluster.ts`, controlled by `API_COPIES` (default `1` for small standby servers; `4` on the ThinkPad).
- Move shared coordination into Redis when `REDIS_URL` is configured, keeping in-memory fallback when unset (`light` standby servers): outgoing pacing (`server/src/manga/pace.ts`), per-IP rate limits (`server/src/lib/http.ts`), panel seat leases (`server/src/panels/seats.ts`), and `readerAsked()` idle detection (`server/src/manga/walk.ts`).
- Gate periodic background jobs (`server/src/api.ts`) so only copy 0 runs them (Browse warm-up, daily prefetch, manga walk, R2 keeper, adult/fill/cover/lang jobs, tracker sync, `server_seen`, feed prune, admin commands). Copies 1 to 3 serve HTTP only and tail `walk/shelf.jsonl` to pick up new series saved by the walk.
- Move `Scheduler` queue and worker slot ownership into the `engine` HTTP service (`server/src/engine/serve.ts`) so all 4 API copies submit jobs and the engine schedules live reading ahead of panels without slot collisions. API copies keep multi-host selection and `ENGINE_FALLBACK_URLS` fallback.
- Share the page cache (`server/src/manga/disk.ts`) and archive (`server/src/lib/archive.ts`) directly on the filesystem: every copy reads directly from disk and writes via atomic temp-file rename (avoiding stale in-memory misses across copies), while only copy 0 runs periodic directory scans and oldest-first eviction sweeps.
- Set CPU limits and relative shares for the 8-core / 16-thread ThinkPad:
  - Breader `api` (`infra/compose.yml`): `API_COPIES=4`, `cpus: 4.5`, `cpu_shares: 1536`.
  - Breader `engine` (`infra/compose.yml`): `ENGINE_WORKERS=6`, `cpus: 6`, `cpu_shares: 1536`.
  - Paribelle services (`/Users/anubhav/anubhav/pom/infra/compose.yml`): `cpu_shares: 512`, keeping `RENDER_CPUS` default at `3`.

## Other options

- Route engine jobs through API copy 0 over localhost: rejected because it couples voice and panel availability to one API worker instead of the engine process that already owns the threads.
- Keep `Scheduler` inside every API copy with Redis slot locks: rejected due to extra lock-expiry complexity and coordination lag.
- Keep the full disk cache file index inside Redis: rejected because Redis is capped at 1 GB `allkeys-lru` and a large file list would evict cached API answers and add Redis work to every page hit.
- Lower Paribelle's `RENDER_CPUS` from `3` to `2`: rejected so Paribelle renders keep full speed when Breader is quiet, relying on `cpu_shares` (1536 vs 512) during contention.

## Result

- Easier: API throughput scales across 4 CPU threads without duplicate outgoing manga requests, broken rate limits, oversubscribed engine workers, or stale disk cache misses, while Breader gets 3x CPU share over Paribelle under contention.
- Harder: Redis becomes the coordination layer for multi-copy limits and seats (with safe local fallback if unreachable), the engine HTTP contract changes from caller-picked slots to job submission, and copy 0 must stay healthy for background chores and disk cleanup (cluster primary restarts any exited worker).
