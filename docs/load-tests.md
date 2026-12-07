# Load tests

How many readers one API serves at once, and what gives out first.

## The test

`infra/load/readers.mjs`. Each fake reader:

1. Makes a library of its own (`POST /v1/libraries`), with its own address (`x-forwarded-for`).
2. Browse: a page of AniList's popular list, where its series are read, 24 covers, 6 at a time.
3. Search: the names drop-down for "y", "yo", "yot", "yots", then AniList's and the sites' search.
4. A series (Yotsuba to!): its sheet, copies, chapters, and its place saved (`/sync/push`).
5. Reads one of 3 warmed chapters, a page every 5 s, its place saved every 5 pages. Then again.

A page every 5 s is faster than a real reader, so each fake reader is worth more than one real one.

## How to run it

Test stack only (compose project `breader-manga`), never production.

1. Make an env file for the side copy, outside the repo: the stack API's env
   (`docker inspect breader-manga-api-1`), with `CLIENT_IP_HEADER=x-forwarded-for`,
   `PUBLIC_URL=http://localhost:8797`, and `http://localhost:5173` in `ALLOWED_ORIGINS`.
2. Start the side copy: `ENV_FILE=<that file> infra/load/side.sh`. `DIST=` runs a built
   `server/dist/api.js` instead of the image's. `COPIES=` runs that many API copies on one port.
3. Warm the test pages once: `infra/load/inside.sh --warm`.
4. Pause the stack's busy neighbours for clean numbers:
   `docker pause breader-manga-flaresolverr-1 breader-manga-worker-1` (unpause after).
5. Run: `infra/load/inside.sh --readers 1000 --minutes 2 --ramp 30`. Past about 700 readers per
   process, add `GENS=3` (each process runs `--readers` of its own).

Run it from inside Docker's network (`inside.sh`). From the Mac through the published port,
Docker's port forwarding gives out first, near 150 readers.

## Results, 2026-11-07

Dev at `c09b9c3`. A Mac (M5), Docker with 10 CPUs and 7.75 GB. The database is in the next
container, so each trip to it takes well under a millisecond. Manga search took 6 s in every run
with FlareSolverr paused; that is the test, not the code.

From the Mac through the published port (before the cause was found):

| Readers | Requests a second | p95 all | Failed | Note |
|---|---|---|---|---|
| 100 | 50 | 42 ms | 0 | |
| 150 | 73 | 376 ms | 0 | pages p95 776 ms |
| 200 | 80 | 4.7 s | 0.9% | pages time out at 15 s |

From inside Docker's network, quiet stack, one API copy:

| Readers | Pool | Requests a second | p95 all | Saves p95 | Failed |
|---|---|---|---|---|---|
| 800 | 5 | 389 | 27 ms | 29 ms | 0 |
| 800 | 15 | 389 | 28 ms | 28 ms | 0 |
| 1,200 | 5 | 577 | 136 ms | 2.7 s | 0 |
| 1,200 | 15 | 574 | 331 ms | 2.4 s | 0 |
| 2,000 | 5 | 731 | 4.0 s | 9.1 s | 1.0% |

Several API copies on one port (`cluster.mjs`), pool 5 each:

| Copies | Readers | Requests a second | p95 all | Saves p95 | Failed | API memory |
|---|---|---|---|---|---|---|
| 1 | 2,000 | 731 | 4.0 s | 9.1 s | 1.0% | 445 MB |
| 2 | 2,000 | 951 | 499 ms | 509 ms | 0 | 783 MB |
| 2 | 2,100 (3 processes) | 1,010 | about 140 ms | about 2.8 s | 0 | 766 MB |
| 4 | 2,100 (3 processes) | 1,018 | about 72 ms | about 90 ms | 0 | 1.08 GB |

A 4-copy run with one load process (2,000 readers) failed 1.4%, but the load process sat at 99%
of a core and its own timers ran late (answers "took" 71 s against a 15 s timeout). It measured
itself, so it is left out. The 3-process runs also peaked near 99% a process, so the 4-copy
numbers may be better than shown.

## What was found

- The old "fails at 150" was Docker's port forwarding on the Mac, not Breader.
- One API copy's wall is its one main thread (about 100% of a core), not the database pool.
  Pool 5 and pool 15 measured the same with the database next door.
- With 2 copies, 2,000 readers ran clean. With 4, saves dropped from about 2.8 s to 90 ms at p95.
- CPU profile of one copy at 1,200 readers (`--cpu-prof`):
  - About 18%: copying each page and cover. Hono's CORS adds `Vary: Origin` after the route
    answers, which rebuilds the answer as a real `Response` and copies its bytes
    (`hono/dist/middleware/cors`, `c.header` after `next()`). Fixed: pages and covers skip it
    (below).
  - About 10%: the names drop-down's `distance` (`server/src/manga/names.ts`).
  - About 9%: garbage collection. About 8%: writing to sockets.
- A place save makes about 12 trips to the database: one for the session, then about 10 inside
  one transaction (`server/src/routes/sync.ts`). In production every trip goes to Mumbai.
- Supabase free (Nano, checked 2026-11-07, supabase.com/docs/guides/platform/compute-and-disk):
  60 direct connections, 200 pooler clients, 15 queries at once (default pool size).

## Public pages and covers, before and after (2026-11-07)

ADR 0001, point 1: pages and covers skip CORS and need no sign-in. Same test, 1,200 readers
(`GENS=2`, 600 each), 2 minutes, one API copy, quiet stack. Built `server/dist/api.js` of each,
run in turn: before, after, before, after. CPU is the API container's average (`docker stats`).

| Run | Requests a second | p50 | p95 all | Pages p95 | Covers p95 | Saves p95 | Failed | CPU |
|---|---|---|---|---|---|---|---|---|
| Before, 1 | 561 | 42 ms | 874 ms | 330 ms | 140 ms | 7.8 s | 31 (0.04%) | 228% |
| After, 1 | 583 | 3 ms | 17 ms | 18 ms | 13 ms | 17 ms | 0 | 119% |
| Before, 2 | 581 | 10 ms | 118 ms | 110 ms | 75 ms | 994 ms | 0 | 174% |
| After, 2 | 583 | 3 ms | 15 ms | 15 ms | 11 ms | 14 ms | 0 | 113% |

- After: about half the CPU, and every kind of answer is quicker, saves too, as the one main
  thread is no longer busy copying pages.
- The two "before" runs differ a lot (874 ms and 118 ms at p95); the two "after" runs don't.
  Why "before, 1" was slower is not checked yet. The failures there were saves answering 500.
- Cloudflare keeping pages (once the Cache Rule is in) takes most page asks off the server too;
  not measured here.

## Voices and panels: the engine (ADR 0002)

`infra/load/voices.mjs`, against an API with an engine (`ENGINE_URLS`). Test stack only, never
production. It runs at once:

- `--live N` readers reading aloud on the server, as the app does: passages of `--passage`
  sentences, a sentence playing while the next two are asked for, a few seconds' rest between
  passages. Each logs in to `OWNER_EMAIL` (`OWNER_PASSWORD`), an account in the API's
  `SPEECH_EMAILS` with its address confirmed, so each has a line of its own. Reported: first sound
  (each passage's first sentence), each sentence, stalls (playing waits for the next).
- Audiobooks were part of this until 2026-11-09, when they moved to readers' devices only; the
  numbers below with audiobooks are from before.
- The server voice reads Phonon's voices only since 2026-11-28 (ADR 0005); the runs below with
  Piper or Kokoro are from before. `--voice` is `phonon:everly` now; another language's voice
  takes `--lang` too, for sentences in it (`--voice phonon:noemie --lang fr`, ADR 0006).
- `--panels N` readers having a chapter of Yotsuba to!'s panels found, a page every `--page-ms`.
  Clear `page_panels` first: pages found before are kept.
- Every second it reads `/health`: the most workers busy and jobs waiting.

How to run it:

1. A side copy of the API and an engine, built from this checkout (`npm run build -w server`),
   on the test stack's network, with `SPEECH_EMAILS` holding the test account. Each run starts
   them afresh with the voices volume's `books/` and `said/` emptied, so no book is left from a
   run before and no sentence comes from the said-cache (the test's sentences are new each run
   anyway).
2. `docker run --rm --network <the stack's network> -v "$PWD/infra/load:/load:ro" -e OWNER_EMAIL
   -e OWNER_PASSWORD <the server image> node /load/voices.mjs --base http://<api>:8787 --live 1
   --books 12 --minutes 2`
3. Books made a second: the change in `/admin/engine`'s `done.book` between 30 s and 90 s in.

Stop a run by removing its container (`docker rm -f`), not only the shell that started it: a
`docker run` left behind keeps loading the engine, and spoils the next run's numbers.

### Phonon (2026-11-28)

The dev stack on the owner's Mac (Docker: 10 cores, 8 GB), `--voice phonon:everly`, 2 minutes a
run, from the host (`--base http://localhost:8787`). No stall and no failed sentence in any run.

| Workers | Live readers | First sound p50 / p95 | A sentence p95 | Most busy |
| --- | --- | --- | --- | --- |
| 5 (old sizing) | 1 | 0.9 s | | 1 |
| 5 (old sizing) | 10 | p95 3.6 s | | 5 |
| 5 (old sizing) | 20 | p95 9.7 s | | 5 |
| 9 (a core each but one) | 10 | 1.4 / 4.0 s | 3.3 s | 6 |
| 9 (a core each but one) | 20 | 1.6 / 2.8 s | 4.5 s | 6 |

- Only 6 of 9 busy: the memory budget (half the memory free, 2.7 GB here) holds 6 Phonons at
  400 MB each (`models.ts`; about 360 to 390 MB measured). The ThinkPad has more memory free.
- Voice speed under that load, as the Infra tab shows it: 6.3x faster than speech (9.1x alone).
- Not checked yet: the ThinkPad itself.

### Phonon 40m, French (2026-11-28)

The `breader-langs` stack on the same Mac, `--voice phonon:noemie --lang fr`, 2 minutes a run,
from the host (`--base http://127.0.0.1:8797`). No stall and no failed sentence.

| Workers | Live readers | First sound p50 / p95 | A sentence p95 | Most busy |
| --- | --- | --- | --- | --- |
| 9 | 1 | 0.7 / 0.8 s | 2.1 s | 1 |
| 9 | 10 | 1.1 / 1.9 s | 2.7 s | 5 |

- Only 5 of 9 busy: the budget (2.4 GB here) holds 5 Phonon 40m at 425 MB each (`models.ts`).

### Results (2026-11-08)

The test stack on this desktop (Docker: 16 threads of 8 cores, 16 GB), the defaults (4 workers of
4 threads, `ENGINE_BESIDE_LIVE` 0), Kokoro `af_heart`, `--passage 2`, about 1.7 minutes a run.

| Load | First sound p50 / p95 | A live sentence p50 | Audiobooks, paragraphs a minute | Panels, a page p50 / p95 |
|---|---|---|---|---|
| `--live 1` | 949 ms / 1.0 s | 1.3 s | | |
| `--live 1 --books 1` | 1.1 s / 1.2 s | | 1.1 | |
| `--live 1 --books 4` | 1.3 s / 1.3 s | | 0.6 | |
| `--live 1 --books 12` | 1.2 s / 1.3 s | | 0 (they wait) | |
| `--live 2 --books 12` | 1.0 s / 1.5 s | 1.8 s | 0 (they wait) | |
| `--live 0 --books 12` | | | 44.2 (2.21 sentences a second) | |
| `--live 1 --panels 2` | 1.1 s / 1.2 s | 1.7 s | | 484 ms / 1.0 s, 92 pages |

`--live 1 --books 12` with `ENGINE_BESIDE_LIVE` set higher (books may use that many workers while
someone reads aloud):

| `ENGINE_BESIDE_LIVE` | 0 | 1 | 2 | 3 |
|---|---|---|---|---|
| First sound p50 | 1.2 s | 1.6 s | 1.9 s | 2.1 s |
| Paragraphs a minute | 0 | 15.3 | 27.8 | 37.5 |

- First sound stays near a second, whatever else runs. Books wait while anyone reads aloud, and
  take every worker but one when no one does.
- No stalls in any run: the next sentence was always ready before the one playing ended.
- The panel run's first try had 18 pages answered 409: the load test took a seat once and never
  kept it, so it was given up after 75 s. Fixed (it keeps it every 30 s, as the app does); the
  numbers above are from the run after, with none failed. With the seat kept, panels ran the whole
  run, so first sound there is a little slower than reading alone.

## What each API copy keeps to itself

Resolved for production multi-copy on 2026-12-07 (ADR 0008, `API_COPIES=4` via `server/src/cluster.ts`):

- Disk budgets of the page cache and the archive (`manga/disk.ts`, `lib/archive.ts`): all copies read
  and write straight on disk (atomic temp-file rename); copy 0 alone runs periodic rescans and trimming,
  keeping fresh `.part` files intact.
- Pacing for MangaDex, AniList, MAL, Suwayomi, and trackers (`manga/pace.ts`): atomic Redis Lua scripts
  with local fallback divided by `API_COPIES`.
- Rate limits (`lib/http.ts`): atomic Redis fixed-window Lua script with local memory fallback.
- Background jobs in `api.ts`: copy 0 alone runs them; followers serve HTTP only, share `readerAsked()`,
  `bookFiles.poke()`, and `seen.ts` watcher pings via Redis, and tail `walk/shelf.jsonl`.
- Panel seats (`panels/seats.ts`): atomic Redis Lua leases (`makeRedisSeats`) with local fallback.
- The engine's scheduler (`engine/serve.ts`): moved inside the `engine` HTTP service (`/v1/submit`), so
  all API copies share one queue and slot view.
- In-memory layers of the caches (AniList lists, names, covers): fine, memory once per copy.
- `NameIndex` (`server/src/manga/names.ts`, 2026-12-07 initial benchmark on 20,000 synthetic titles / 40,000 names,
  24 mixed queries): compacted Unicode Radix Trie cut lookup p50 from 6.82 ms to 0.38 ms (17.8x) and p95
  from 10.10 ms to 0.84 ms (12.0x), at 41.5 MB total `NameIndex` heap (+23.8 MB over linear scan's 17.7 MB).

## 2026-12-07 scalability measurements

Measured locally on Mac Docker (`postgres:17-alpine`, `pgvector/pgvector:pg17`, Redis) before shipping
commits `c7482df` through `69e3c68`:

- Hot-path `POST /v1/sync/push` (`sync_push_batch`, 5 warm rounds of 40 two-mutation `read.put` +
  `time.put` saves): dropped from 17 DB queries per save (min 4.69 ms, median 4.98 ms, max 6.01 ms
  on the TypeScript transaction path) to 1 DB query per save (min 0.58 ms, median 0.62 ms, max 0.90 ms).
- Steady-state `GET /v1/sync/pull`: 0 primary (Supabase) queries once the local read copy matches
  `FED` (`mirror_state.fed = FED`) and is caught up (falls back to primary only when missing, lagged
  behind `since`, or needing a `full` resync).
- `NameIndex` 5-round warm run (20,000 synthetic titles / 40,000 names, 24 mixed queries): linear scan
  min 6.49 ms / median 6.97 ms / max 7.72 ms at 17.2 MB heap; compressed Radix Trie min 0.44 ms /
  median 0.48 ms / max 0.57 ms (14.5x speedup) at 42.5 MB heap (+25.3 MB per API copy).
- 4-copy production Docker image burst (`breader-server`, `API_COPIES=4`, inside `breader-dev_default`,
  120 concurrent readers x 8 rounds = 3,000 HTTP requests): finished in 0.72 s at 4,194 req/s with 0
  errors (push p50 24.24 ms / p95 52.33 ms / max 80.62 ms; pull p50 29.14 ms / p95 50.81 ms / max 73.07 ms;
  `anilist/names` p50 10.99 ms / p95 30.97 ms / max 38.73 ms).
- 4-copy Docker container memory during that local test (light test database): 698 MiB total across
  launcher and all 4 worker processes (`SIGTERM` exit code 0).
- ThinkPad CPU limits and shares (`infra/compose.yml` and `pom/infra/compose.yml` commit `8ce6eca`):
  Breader `api` 4.5 cores (`cpu_shares: 1536`, `API_COPIES=4`), `engine` 6 cores (`cpu_shares: 1536`,
  `ENGINE_WORKERS=6`), Paribelle services `cpu_shares: 512` (3x relative weight for Breader under contention).

## Not checked yet

- The ThinkPad's live CPU and memory use under real traffic with 4 copies.
- The trip time from the ThinkPad to Supabase in Mumbai, so the pool size for production.
- Cloudflare catalog JSON edge-cache hit rate (pending step 2 toggle on `/admin` Health tab and rule update).
- The 1,000-reader `infra/load/inside.sh` run against `breader-manga` (test stack was stopped).
- More than 4 copies, or more load processes.
- How the ThinkPad's CPU compares with the Mac's.
