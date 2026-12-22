# Servers

Which machine runs what, how the app picks one, and how a new image reaches them. Main folders: `infra/`,
`server/src/`, `frontend/src/lib/`.

Running them: [infra/README.md](../../infra/README.md). When one breaks: [runbook.md](../runbook.md). Why it's so:
ADRs [0001](../adr/0001-four-servers.md), [0004](../adr/0004-multi-cloud.md) and
[0008](../adr/0008-multi-copy-api.md).

## Home, the ThinkPad

- The ThinkPad runs everything behind a Cloudflare Tunnel (`api.breader.site`), launching `API_COPIES=4` API workers
  via `server/src/cluster.ts` (`cpus: 4.5`, `cpu_shares: 1536`; `engine` has `ENGINE_WORKERS=6`, `cpus: 6`,
  `cpu_shares: 1536`, ADR 0008).
- Shared pacing (`manga/pace.ts`), per-IP rate limits (`lib/http.ts`; an IPv6 home counts as one, logins too,
  `makeCount`), panel seats (`panels/seats.ts`), `readerAsked()` timestamps, and `seen.ts` watcher pings coordinate in
  Redis with local fallback; copy 0 alone runs background chores and periodic disk cleanup while all copies read/write
  `Disk`/`Archive` directly and followers tail `walk/shelf.jsonl`.
- The ThinkPad's updater (`infra/update.sh`, every 5 minutes; GCP's too) pulls each new image and fast-forwards its
  checkout to the image's commit (`follow`), so `compose.yml` changes arrive by themselves; `infra/update.test.sh`
  tests it.

The engine, on the same machine: [voices-and-panels.md](voices-and-panels.md). Its read copy of the database:
[sync-and-data.md](sync-and-data.md).

## The fallback, Azure

- The fallback is Azure (`az1.breader.site`, `infra/azure/`) with its own Suwayomi, asleep until the AWS machine
  (`infra/aws/watch.sh`, every minute) sees the ThinkPad miss 10 minutes, then kept awake until it answers. The app
  lists it in `VITE_API_STANDBY` and asks it only while home is away.
- The fallback has 1 GB (`infra/azure/deploy.sh`; the stack's has 512 MB) and no Redis (`light` in
  `server/src/api.ts`): each kind of answer gets 2 MB of memory (`memoryRoom`, `server/src/lib/cache.ts`), no daily
  prefetch, a small warm-up, and manga's answers kept in R2 under `answers/` so a restart reads them back
  (`server/src/lib/answers.ts`).
- Render (`fb.breader.site`) and the AWS Suwayomi (`sw.breader.site`) are out of the app since 2026-11-24.

## How the app picks a server

- The app knows every server (`VITE_API_SERVERS`, home first), times their `/health` and picks
  (`frontend/src/lib/servers.ts`, `frontend/src/lib/api.ts`); timeouts and gateway errors move to the next.
- The app skips a server whose `/health` says `busy`, never uses one near its egress limit, and asks the next server
  for the voice and panels when home is away.
- A manga cover that fails to load asks its server once and, if it's away, loads from the next, once a server
  (`moveCover`, `lib/coverMove.ts`, `nextMangaServer`); a cover fetched as a picture moves on as manga does
  (`api.manga.raw`).

## Several clouds, ADR 0004

- ADR 0004 (`docs/adr/0004-multi-cloud.md`), live since 2026-11-24 in part: the Azure API (`az1.breader.site`,
  Southeast Asia, `infra/azure/`) and its own Suwayomi are standby, asleep until the AWS machine's `watch.sh` sees the
  ThinkPad miss 10 minutes; the app asks `VITE_API_STANDBY` only while home is away. Modal is the engine on call for
  Azure alone.
- GCP (`gcp.breader.site`, Oregon, `infra/gcp/`) is in `VITE_API_SERVERS` for the Americas: an e2-micro, IPv6 only,
  WARP on only while `update.sh` pulls a new image, one HTTP/2 tunnel connection (egress counts: `infra/README.md`,
  GCP), API calls alone (`JSON_ONLY`, no manga, voice or panels; its `/health` says `jsonOnly`, the build lists it in
  `VITE_API_JSON_ONLY`, and a `manga_off` answer marks a server so too, `movesOn` in `lib/api.ts`; the app asks home
  or Azure for those), egress counted, a standby feeder (run only while `COPY_URLS` lists a copy).
- Not set up yet: the storage pool over R2, B2, Tigris and Fastly (`POOL_MEMBERS`, `server/src/manga/pool.ts`).

## Several servers, ADR 0001 (in progress)

- ADR 0001 (`docs/adr/0001-four-servers.md`): 4 servers, regional read copies, edge-cached pages, the app picks the
  server (no Worker).
- Point 1 built: pages and covers are public (`shared/src/public.ts`), skip CORS, sent with no cookie; errors are
  `no-store`. Live since 2026-11-07, kept by a Cloudflare Cache Rule (`infra/README.md`).
- Points 5 to 7 and the app picking, for any servers and databases, live since 2026-11-24; the busy sign is off unless
  `BUSY_LAG_MS` is set. Not built: points 3 and 4.

## Rules a change must keep

The whole of each: [holding-up.md](../holding-up.md), Services apart, What runs on the servers, and Addresses from
outside.

- Each Suwayomi is on its own network behind a relay; each service lists the settings it gets (`infra/compose.yml`);
  going back: `infra/ship.sh rollback <commit>`.
- With a key set, only images signed by `ship.sh` run (`update.sh`, `infra/README.md`, Signed images); a script
  fetched as it runs is named by a commit, never a branch.
- An address from outside is asked only through `manga/address.ts` (series) or `ai/tools/publicweb.ts` (the AI's
  pages).
