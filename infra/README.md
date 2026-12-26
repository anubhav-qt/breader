# Running Breader

Every write lands in Supabase first. The laptop keeps a live copy, answers the app, and runs the
background work. A server on Azure wakes and answers while the laptop is off, and a small one on GCP
answers API calls for readers in the Americas. The app is static files on Cloudflare Pages, and book
files live in Cloudflare R2. Everything is on free plans; the domain is the one cost.
`breader.example` stands in for the real domain below.

This file is how it's set up and run from day to day. When something breaks: `docs/runbook.md`.

| Address | Goes to | Runs |
| --- | --- | --- |
| `breader.example` | Cloudflare Pages | the app |
| `api.breader.example` | Cloudflare Tunnel → the laptop | `api` (ROLE=laptop), plus `worker`, `mirror`, `tunnel` |
| `az1.breader.example` | Azure Container Apps, Southeast Asia | the fallback: the same image as ROLE=fallback, asleep until the laptop is away (ADR 0004) |
| `sw.breader.example` | Cloudflare Tunnel → a small AWS machine | the watcher that wakes Azure (`infra/aws/watch.sh`), and a spare Suwayomi the app no longer uses |
| `gcp.breader.example` | Cloudflare Tunnel → a GCP e2-micro | the same image, API calls alone (JSON only, no manga), plus a standby feeder (ADR 0004) |
| `<workspace>--breader-engine-engine.modal.run` | Modal | an engine on call for the voices and panels (ADR 0004) |
| — | Supabase, Mumbai | Postgres, the source of truth |
| — | Cloudflare R2 | book files (`breader-files`) and backups (`breader-backups`) |

The app knows every server (`VITE_API_SERVERS`, the laptop first). It times each one's `/health`
as it starts and every few minutes, and uses the laptop unless it's down or much slower than the
quickest other (`frontend/src/lib/servers.ts`). It doesn't pick one whose `/health` says `busy`,
and never uses one that says `egress.near` (ADR 0004). A network error, a 4-second timeout or a
502/503/504/530 moves to the next one. Every write carries an id and applies once, so the retry is
safe.

Any number of servers and read copies can be added, on any host and any Postgres, in any region:
More servers and read copies, below. Live: edge-cached manga pages and covers (Edge cache for pages
and covers, below). See `docs/adr/0001-four-servers.md`.

## Local development

```sh
npm install && npm --prefix ai install
npm run stack      # Postgres ×2, RustFS (stands in for R2), Redis, api :8787, fallback :8788, worker
npm run web        # the app on http://localhost:5173
npm test           # server tests (need the stack running), then the app's, the marker's and infra's
npm run voices -w frontend   # once, 1.2 GB: the voices, for reading aloud and the browser tests
npm run test:browser   # a reader's journeys, on the built app and the real API (e2e/; the stack's Postgres and files)
npm run stack:down
```

`http://a.localhost:5173` and `http://b.localhost:5173` act as two separate browsers for trying
sync and "Open library". To watch failover, run `docker compose -f infra/compose.dev.yml stop api`;
the app moves to :8788 within one request. Start it again and the app moves back within a minute.
`infra/dev.env` and `infra/dev-backup.agekey` are throwaway local values, safe to commit.
The status page is at http://localhost:8787/admin, with the `ADMIN_TOKEN` from `infra/dev.env`.

## Setting up production

Do these in order. Each step says which settings it produces; they go in `infra/.env` (from
`.env.example`), `infra/.env.ship` (from `.env.ship.example`, for shipping), or the `.env` of a server
beside home (step 8). Save them all in your password manager.

### 1. Domain

Buy the domain at Cloudflare Registrar, so its DNS is already on Cloudflare.

### 2. Supabase

1. New project, region **South Asia (Mumbai)**, a strong database password.
2. Project Settings › Data API: turn it **off**. The app never uses it, and every table already
   has row-level security with no policies.
3. **Connect** shows the connection strings. Put in the password:
   - Transaction pooler (port 6543) → `PRIMARY_URL`
   - Session pooler (port 5432) → `PRIMARY_SESSION_URL`, and `PRIMARY_MIGRATE_URL` in `infra/.env.ship`
4. Its certificate authority into `server/certs/supabase-ca.crt`, checked as `server/certs/README.md` says,
   so every server knows the database is really Supabase's. Without it connections are encrypted, not checked.

Both poolers work over IPv4. The direct connection is IPv6-only on the free plan. Free projects
pause after 7 days without activity; the worker and the monitor on `api.`'s `/ready` keep it active.

### 3. R2

1. Create buckets `breader-files` and `breader-backups`.
2. `breader-files` › Settings › CORS policy:
   ```json
   [{ "AllowedOrigins": ["https://breader.example"], "AllowedMethods": ["GET", "PUT", "HEAD"],
      "AllowedHeaders": ["content-type", "x-amz-checksum-sha256"], "ExposeHeaders": ["ETag"], "MaxAgeSeconds": 3600 }]
   ```
3. `breader-backups` › Settings › Object lifecycle rules: delete prefix `daily/` after 7 days and
   prefix `weekly/` after 28 days.
   `breader-files` › Settings › Object lifecycle rules: delete prefix `answers/` after 35 days.
   The fallback keeps manga's answers there, each for a month at most, and R2 forgets nothing
   by itself.
4. Manage API tokens, two tokens:
   - **laptop**: Object Read & Write on both buckets → `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`
   - **fallback**: Object Read & Write on `breader-files` only, for the servers beside home (step 8)
5. The S3 endpoint `https://ACCOUNT_ID.r2.cloudflarestorage.com` → `S3_ENDPOINT`.

### 4. Backup key

```sh
brew install age
age-keygen -o breader-backup.agekey   # prints "Public key: age1…"
```

The public key goes in `BACKUP_RECIPIENT`. Keep the key file in your password manager and **delete
it from the laptop**. Backups are encrypted to it, so the laptop can write them but can't read them.

### 5. Secrets

```sh
openssl rand -base64 48   # KEY_PEPPER
openssl rand -base64 48   # SESSION_SECRET
openssl rand -hex 24      # MIRROR_PASSWORD
openssl rand -hex 32      # ADMIN_TOKEN, which opens the status page
openssl rand -hex 24      # REDIS_PASSWORD, letters and digits only
```

`REDIS_PASSWORD` may be left out: Redis then asks for none, as before. After adding it,
`docker compose -f infra/compose.yml up -d`. A server never starts with the secrets in `infra/dev.env`,
which are public.

Each service is given only the settings it reads. One the worker, `migrate` or the engine starts to
read goes in its list in `compose.yml`; `node --test infra/compose.test.mjs` fails until it does.

Every server needs the same `KEY_PEPPER`, `SESSION_SECRET` and `ADMIN_TOKEN`. Changing
`KEY_PEPPER` stops every library key from working, and changing `SESSION_SECRET` signs every
reader out.

**Logins.** Readers can log in with Google or with an email and a password; a key still works
without either. Without the settings below the server offers email only, and sends none: its log says
so (in development with the email's link).

- Google: console.cloud.google.com › a new project › Google Auth Platform. Branding: app name
  Breader, your support email, authorised domain `breader.example`. Audience: External, then
  **Publish app** (email and profile need no review). Clients › Create client › Web application:
  JavaScript origin `https://breader.example`, redirect URIs
  `https://api.breader.example/v1/auth/callback/google` and the same on `az1.` and `gcp.`. Its ID
  and secret → `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (every server).
- Email: Resend (free, 100 a day, 3,000 a month) › Domains › add `breader.example` and put the
  records it shows into Cloudflare DNS (DNS only), then wait for Verified. API keys › create one
  with sending access → `RESEND_API_KEY` (every server). Mail comes from
  `hello@breader.site` unless `MAIL_FROM` says otherwise.
- `PUBLIC_URL` is each server's own address, where Google sends readers back:
  `https://api.breader.example` on the laptop, `https://az1.breader.example` on Azure.

**The server voice.** The laptop can read aloud for devices too slow for a voice of their own,
in the app's own voices (Phonon, ADR 0005), sending each sentence as
MP3 (about 22 MB an hour). There's no switch: the app checks the device as a book opens
(`frontend/src/features/reader/able.ts`: under 2 GB, no workers, or making sound under 1.5 times
faster than it's said) and only such a device reads on the server; the check stays on the device.
It's open to any reader signed in with a confirmed address (the laptop's engine, or Modal's through
Azure while the laptop is away); a slow device that isn't signed in reads itself as best it can. Each login has its own line
at the engine, so one reader can't hold up the rest, and past 24 sentences waiting it answers busy.
Such a device reads only on a server, never itself mid-book (it couldn't keep up, and hasn't the
voice): busy, the app asks again for up to a minute; the laptop away, it asks Azure; none there, reading
stops and says so.
Each language's Phonon model downloads into the `voices` volume the first time it's asked for,
about 65 to 80 MB, and each voice after it a few hundred KB (1.15 GB for all 15 languages), from Breader's R2 bucket `breader-models`
(`models.breader.site`; `node infra/models.mjs` puts them there from Hugging Face, before the server or the app that asks for them ships). The ThinkPad's
engine fetches every language's files ahead while it's quiet (`ENGINE_FETCH_AHEAD=1` in `compose.yml`).
A book reads in its own language's voices (ADR 0006): the API's `ai-langs` job asks the tidier's
model which language each book is in, from a few passages, a few seconds after its file comes in
(when neither Codex nor NVIDIA can be reached it keeps `und`, the app asks the reader, and the model is
asked again in 30 minutes). The `ai-adult` job asks the same model whether each book is 18+, from
its title, author and a few passages, once per file, for the app's 18+ switch. A file that brings nothing for 30 s is tried again, 3 times, then the
reader sees an error (`STALL_MS`, `server/src/speech/files.ts`). The voices run in the engine (below), on one thread a worker, about 8
times faster than it's said (an M-series Mac; the ThinkPad not measured yet). A sentence takes
about half a second on the engine, and a reader's first one starts at once: one worker is always left for
reading aloud.
Each sentence's sound is kept in the `voices` volume, by a hash of its voice and text (read at 1x; the app sets the speed), up to
`SPEECH_CACHE_MB` (4096 by default), the ones used longest ago going first: a book read again, or
on another phone, is spoken once. The sound is kept, though no text is.

**Audiobooks** are made on readers' own devices only, never on the laptop. `/v1/audiobooks/info`
says so, and the rest of `/v1/audiobooks/*` answers 410, for apps opened before this. Books once
made on the laptop carry on on the device from the parts it downloaded. What the laptop made is
still in `voices/books/`; nothing reads it now, and it can be deleted.

**The engine** (`server/src/engine/`, ADR 0002) runs the voices and the panel model for the API:
the `engine` service, the same image run as `node dist/engine/main.js`, reached only by the API
at `ENGINE_URLS` (`http://engine:8790`). The API's scheduler hands it each job: reading aloud
first, then panels, everyone taking turns. It sizes itself from the machine: a
worker for each core but one, as Phonon reads on one thread (7 on the ThinkPad), each holding the
models its jobs need, up to half the memory free at start; panels use only as many at once as
their four threads fit the cores (2 on the ThinkPad). The admin page's Infra tab shows the voice's
speed there, over its latest 50 sentences. Its own settings, in `infra/.env`:
`ENGINE_WORKERS`, `ENGINE_THREADS` (threads a worker), `ENGINE_MEMORY_MB` (what its models may
hold), `ENGINE_LOW_MB` (short of memory below this: it then starts only live reading; 1 GB or a
quarter of that). Panels leave one worker of each engine for reading aloud. `/health` says how busy it is;
`/admin/engine` (admin token) gives each worker's models and memory. More engines, on other
machines with Docker: run the `engine` service there with `ENGINE_TOKEN` set (16 characters or
more) and port 8790 published, open to the laptop only (a firewall rule, or a private network
such as Tailscale), then add its address to `ENGINE_URLS` on the laptop (comma separated), with
the same `ENGINE_TOKEN`.

**Manga from MangaDex.** The Manga shelf's MangaDex tab finds series there and reads them
through the laptop: MangaDex lets only its own site fetch its pages in a browser, so its API, its
covers and its pages all come through here. Anyone can look through it; pages are for browsers
signed in to a library, which a series joins as it's read. However many
read at once, the laptop keeps to MangaDex's limits for its one address (four calls a second, 35
chapters opened a minute), so a busy minute waits instead of getting the address blocked. Pages
fetched are kept in the `manga` volume, up to `MANGA_CACHE_MB`: 153600 (150 GB) on the ThinkPad,
enough that a page fetched once stays, and 2048 elsewhere. Only when it's full do the pages read
longest ago go, never so many that the disk has under 5 GB free, and the API tells Sentry once a
day when it's past 90% or has let pages go (TODO.md › Manga on an HDD is the plan for then); none go
to R2. Its answers (searches, series, chapter lists), and the AI's notes on each
book, are kept in the `redis` service (`REDIS_URL`), 1 GB at most, so a restart doesn't ask MangaDex
or Supabase for them again; if Redis stops answering, the API asks MangaDex instead and logs a warning. The API sets
Redis's room itself each time it connects, so a laptop on an older `compose.yml` gets the 1 GB too.
What was asked lately is given straight away for three days, and fetched again behind the reader
once it's old. Once a day at 04:00 in India (and soon after a start, if the last run was over a day
ago), the API fetches the first 100 series of each of Browse's orders, with every kind on and with
each kind alone, and everything their sheets ask for: other places, copies, chapters and covers.
The status page shows it as **Browse lists refresh**. Browse's AniList lists (Popular, Trending, Top
rated) are warmed every 15 minutes too: the first 20 pages of each (600 series), and 5 of each kind
alone, each series looked for on the sites and its cover kept. The fallback does less
ahead of readers: no daily prefetch, and only 2 pages of each list and 1 of each kind. A list's page and where a series is
read are given straight away for a month, and asked again behind the reader after 6 hours and 3
days. The app asks where a whole page of series is read in one call
(`/v1/manga/anilist/found?ids=`), looking up alone only those the server doesn't know yet, and
fetches the next page while the reader is still on this one. A search shows AniList's best matches
first (`/v1/manga/anilist/search`), as AniList takes spacing loosely ("full metal alchemist"),
kept a day and given for a month. As a search is typed, the names of the series in those lists
drop down under the box (`/v1/manga/anilist/names`, from memory, a few milliseconds), spelt right
even when typed a letter or two off ("solo levelling" finds Solo Leveling); picking one searches
it. MangaDex is never sent `<` or `>`, which it refuses, and a refusal of its own says so. On the ThinkPad (`MACHINE=laptop`), every
library's manga is kept on the SSD ahead of its readers too: every 15 minutes, each library's
series, read most lately first, the chapter each is read to and the ten after it, one page at a
time, the libraries taking turns a chapter each, and a series several read fetched once. Its reads
don't count as a reader's, so a series only it has touched still looks unread. The status page shows it as **Manga on
the SSD**; `MANGA_KEEP=true` or `false` turns it on or off elsewhere. The ThinkPad also walks
Browse's lists ever deeper whenever readers have been quiet 20 seconds (`server/src/manga/walk.ts`):
each day 1,500 Popular, 1,500 Top rated, 1,000 Updated and 1,000 Trending, then 18+ the same, each
series saved as its sheet asks for it, no pictures. Where it got to and what it saved are in
`MANGA_ARCHIVE_DIR/walk` (`walk.json`, `walk-seen.txt`), so it never starts over. After the daily
prefetch, the update pass fetches again what the sites updated since its last run. The status page
shows them as **Saving more manga** and **Saved manga update**; `MANGA_WALK=true` or `false` turns both on or
off elsewhere. An answer the store has lost but the archive kept is given at once, and fetched again
behind the reader. Series for adults show only to readers who turn on
**Show 18+**, and series tagged loli or shota never show. `MANGADEX=false` turns it all off.
`MAL_CLIENT_ID` (Breader's app at myanimelist.net/apiconfig) lets readers bring in a MyAnimeList list;
without it only AniList lists come in. With `MAL_CLIENT_SECRET` too, readers connect MyAnimeList in
Settings to keep their list in step; `ANILIST_CLIENT_ID` and `ANILIST_CLIENT_SECRET` (Breader's app at
anilist.co/settings/developer) do the same for AniList, and `MANGABAKA_CLIENT_ID` and
`MANGABAKA_CLIENT_SECRET` (Breader's Web app at mangabaka.org/my/apps) for MangaBaka. Each app's redirect
URL is the app's own page for it: `https://breader.site/anilist`, `https://breader.site/mal` and
`https://breader.site/mangabaka` (`http://127.0.0.1:5173/...` or `http://localhost:5173/...` on dev, as each
app lists it); Pages serves them from `anilist.html`, `mal.html` and `mangabaka.html`. A site without its
pair isn't offered. All six come in the image too, sealed with `ADMIN_TOKEN` (`server/trackers-keys.enc`, as the NVIDIA key is), so
production needs none of them in `.env`; one set there wins. After a new key or `ADMIN_TOKEN`, run
`npm run seal-trackers -w server` on a machine with `infra/.env.mal` and `infra/.env`, commit the file
and ship. A token that doesn't open it leaves the trackers off and says so in the API's log. The sync
runs every minute on the ThinkPad; `TRACKER_SYNC=true` or `false` says otherwise elsewhere.
The fallback has it too, with a Suwayomi of its own beside it on Azure (*Azure, GCP and Modal*). It has no
Redis, so each kind of answer gets 2 MB of its memory, the ones used longest ago going first, and
what the sites were asked (searches, series, chapter lists, where a series is read) is kept in R2
as well, under `answers/` in `breader-files` (`server/src/lib/answers.ts`): after a restart it's
read back, not asked again. R2 slow (2 s) or down is a miss, never an error. To stay inside R2's
free plan, an answer that hasn't changed isn't written again, and a day stops at 20,000 writes
and 100,000 reads. Only the fallback writes there; the laptop doesn't.

**Manga sources: Suwayomi.** One more service holds manga for every reader: `suwayomi` runs
Mihon's extensions, from the Keiyoushi store (`EXTENSION_STORES`, its `index.pb`: Keiyoushi took
`repo.json` away on 2026-12-16, and a Suwayomi that can't fetch its store as it starts forgets it: Breader
gives it back as it next asks for the list, `extensions/client.ts`). The API asks it itself, so a manga search looks in
each installed extension as well as MangaDex, the same for everyone; readers never reach it. Its
web page has no port of its own. To open it, on the laptop, for as long as the command runs:

```sh
docker compose -f infra/compose.yml run --rm -p 127.0.0.1:4567:4567 suwayomi-relay
```

then http://localhost:4567, from elsewhere through `ssh -L 4567:localhost:4567 laptop`.

Extensions are code written by others, so `suwayomi` and `suwayomi-trial` are each on a network of their
own with a relay (`suwayomi-relay`, `suwayomi-trial-relay` in `compose.yml`): the API and the worker ask
the relay, and neither Suwayomi can reach Redis, the copy, the API, the worker's proxy, the engine or the other one.
`sh infra/networks.test.sh` starts it all with stand-ins and checks who reaches whom.

Breader's Default Sources are a list in code (`server/src/extensions/defaults.ts`): home's worker
installs each one that's approved and marks it core within a minute, so no visit is needed. Today:
MangaFire, Weeb Central, Asura Scans, Mangago, MangaHere, MangaTown and MangaHub, with MangaDex.
To change them, change the list and ship. One taken out of the list stays core until it's uninstalled
on Suwayomi's page; one turned off or refused is never put back on. One no reader should have goes in
`GONE_SOURCES` (`shared/src/extensions.ts`) too, and is taken off by itself: Atsumaru since 2026-12-22,
as its site has blocked home's internet address since 2026-12-12.

- **MangaFire** (the "all" one) and **Weeb Central**: in a trial each had all ten well-known series
  asked for, pages 1067x1600 or sharper. Between them a series is almost never missing.
- If one closes for good, **MangaKatana** stands in best (ten of ten too, pages of mixed sizes).
- Leave out Comick and Mangakakalot (they need a Cloudflare bypass Suwayomi doesn't run here) and
  Flame Comics (it fails every search).

The worker updates the installed extensions once a day, as a site that moves to a new address is
mostly mended by its extension's next version (**Manga sources update** on the admin page).

Suwayomi's Java heap is held to 1 GB and the whole container to 2 GB, swap included (`compose.yml`);
past that only it restarts. With 438 sources installed and the WebView on it peaked at 1.2 GB on
the Mac (2026-12-22).

Its WebView (`KCEF_ENABLED`, a Chromium in the image) is on, here and on the test one: some sites make the
keys their API asks for in their own page, MangaFire since 2026-12-17, and nothing there reads without
it. It starts with Suwayomi and needs nothing set up. Chromium's own sandbox is off in that image, so the
container and its network are what fence it in.

**The test Suwayomi.** `suwayomi-trial` tries each source a reader asks for, and checks every approved
or off one once a day, one a minute (`server/src/extensions/`, `SUWAYOMI_TRIAL_URL` on the worker).
It's small on purpose (1 GB, 700 MB until 2026-12-22, and a 384 MB heap), so a source that needs too much memory fails its
trial. It has its own volume and no published port: only the stack reaches it. While it doesn't
answer (starting, or restarting after a source filled it), no source is tried, so none fails for it.
It needs no setting up: new or wiped, it fetches the store's list at its first install.

A series from a source is known by the source and its address on the site
(`sw:<source>:<address>`, the address in base64url), the same on every Suwayomi, so the laptop's
and Azure's read the same libraries. One a Suwayomi hasn't seen yet is taken in by its
address the first time it's asked for: a backup holding that one series is restored, then it's
taken out of Suwayomi's library again. Libraries from before this kept Suwayomi's own number for a
series (`sw:353`), which only the laptop's knew; a device still sending one never writes it over
the new id.

Keiyoushi marks most big sites 18+, as each has some series for adults, but Breader judges each
series by its own genres: one marked Adult, Hentai, Smut, Erotica or Pornographic shows only with
**Show 18+**, and one marked loli or shota never shows. Each series' kind (manga, manhwa, manhua or
comic) comes from its type among those genres too; one whose site doesn't say shows only while
every kind is on in Browse.

**Manga panels.** The panels on manga pages are found with the panel model (`ai/panels`, the
round `ai/panels/model/live.json` names, published as a GitHub release, not kept in git), and the app reads a page a panel at a time, and zooms, by
them instead of by its own finder. It's for manga from Japan only: a manhwa, manhua or comic is
never read a panel at a time, nor its pages sent to the model; a series whose site doesn't say its
kind is taken for manga. Every reader's device runs the model itself, about 40 MB fetched the first
time (a tenth of a second a page where the browser lends it the graphics chip, a second or more on
the processor), all but iPhones, iPads and devices with under 4 GB, which can't hold it (it crashed
Safari on an iPhone 13). Nothing else finds a manga's panels: until the model's ready, and on those
devices while the laptop has no seat for them, a page nobody's read before shows whole. Device and
laptop read a page exactly as the trainer's guesser does (`shared/src/panels.ts`, `findPanels`; from
round 22 with 40 pixels of blank paper round it, `marginOf`, so panels at a page's edge keep their corners), so
what they find is what the round was scored on (`ai/panels/README.md`, Keeping the model).

A page's panels, once anyone has them, are kept in Supabase for every reader (`page_panels`, by
chapter and page, either size of it), and the app asks for a chapter's as it opens, with no seat
and from any server, before its own model runs: a page someone's read is a lookup, on any device,
iPhones included. What the laptop finds is kept at once, and so is what the owner's devices find;
what any other device finds waits in `page_panel_offers` until a second library's device finds the
same (as many panels, each overlapping its match by 90%), so no one reader can put wrong panels on
everyone's page, and is let go of after 30 days unmatched. Readers on the same page at once share
the one finding. A new round of the model sends the earlier rounds' panels to `page_panels_archive`
as the API starts on it (`server/src/panels/kept.ts`, `archiveOlder`, round built in from
`live.json`), so readers get only the new round's, found again as they're read: by the laptop for a
reader with a seat, or two devices. The archive is never sent to readers; it's kept to compare
rounds or train on. Pages from Suwayomi are kept by its chapter
numbers, so a Suwayomi started afresh needs its rows cleared:
`DELETE FROM page_panels WHERE chapter LIKE 'sw:%'`. A page takes a few hundred bytes. `page_panels`
is fed to the laptop's copy, so it's in its backups; the archive and the offers are in none, as panels are only found again.

The laptop finds them for devices that can't (`frontend/src/features/reader/able.ts`: iPhones,
iPads, under 4 GB, a panel model that broke there, or no graphics chip and a slow processor), and for
any other device with its Panels on server switch on (Aa, in the Panels layout; off to start with,
kept on the device). Such a device takes a seat in the Panels layout of a manga from Japan, and gives it back
on leaving the layout or the manga, or after 75 seconds without a word. The laptop finds them for
`PANEL_SEATS` readers at once (8), and the owner's accounts (`SPEECH_EMAILS`) always have one
besides. When they're all taken, the app says how full it is, live, and takes the first seat that
frees up. The model runs in the engine (above), and readers' pages take turns. A bigger
machine, or another engine, finds more pages at once: then raise `PANEL_SEATS` with it.
While the laptop is away, Azure hands the work to Modal's engine (ADR 0004); GCP finds none.

Errors go to Sentry (free plan, 5,000 errors a month). At sentry.io create a project on the
**Browser JavaScript** platform (one project takes the app, the API, the worker and migrations,
each tagged by `component`, and the server's by `role` and `release` too), then copy Project
settings › Client keys › DSN → `SENTRY_DSN` (every server) and `VITE_SENTRY_DSN` (`infra/.env.ship`).
Without them, errors are only logged. The server's are sent from its first line on, so a start
that fails (bad settings, a migration that can't run) shows there too. A lost database connection isn't sent
(it retries by itself; a long outage shows on the uptime monitor), nor the app's noise (`frontend/src/lib/noise.ts`).

### 6. GitHub

1. Push the repository. Sign in on the machine you ship from: `gh auth login`, then
   `gh auth refresh -s write:packages` and `gh auth token | docker login ghcr.io -u OWNER --password-stdin`.
2. The first `npm run ship` builds `ghcr.io/OWNER/breader-server`. Your profile › Packages ›
   breader-server › Package settings: make it **public**, so every server can pull it without
   credentials. It holds code only, no settings.

`IMAGE` in `infra/.env` is `ghcr.io/OWNER/breader-server:latest` (owner in lowercase).

**Signed images.** Off until there's a key. With one, a server that updates itself runs only an image
signed on the machine you ship from, so a stolen GitHub login can't put its own there. To turn it on:

1. Install cosign, the same major version everywhere: here (`brew install cosign`), and on the laptop
   and GCP in `/usr/local/bin`.
2. Here, outside the repository: `mkdir -p ~/.breader-sign && cd ~/.breader-sign && cosign generate-key-pair`.
   Keep `cosign.key` and its password in your password manager, and nowhere else.
3. `IMAGE_SIGN_KEY=$HOME/.breader-sign/cosign.key` in `infra/.env.ship`, then ship. The image step asks for
   the key's password (or reads `COSIGN_PASSWORD`).
4. `cosign.pub` on each server, outside the checkout, and `IMAGE_PUBLIC_KEY=<its full path>` in its `.env`
   (`infra/.env`, `infra/gcp/.env`). From then on an image that isn't signed is left out, and `update.log`
   says so.

The image a server runs as you turn it on is trusted as it is. `rollback` refuses a commit whose image isn't
signed; if you trust one from before the key, sign it: `cosign sign --key ~/.breader-sign/cosign.key <image>@<digest>`.
It doesn't cover Azure and Modal, which take what `IMAGE` names when you deploy them, nor `compose up` by hand.

### 7. The laptop

Only one laptop runs the stack at a time (see *Moving the laptop* below).

On a Mac:

1. Docker Desktop › Settings › General: **Start Docker Desktop when you sign in**.
2. System Settings › Battery › Options: **Prevent automatic sleeping on power adapter when the
   display is off**. A closed lid still sleeps the Mac; Azure answers until it wakes.

On Linux (Arch shown; other distributions name the packages differently):

1. Docker, started at boot, usable without sudo (log out and in after `usermod`):
   ```sh
   sudo pacman -S --needed docker docker-compose git
   sudo systemctl enable --now docker
   sudo usermod -aG docker "$USER"
   ```
   The containers come back after a reboot by themselves (`restart: unless-stopped`).
2. Don't sleep with the lid closed on power. In `/etc/systemd/logind.conf` (or a file in
   `/etc/systemd/logind.conf.d/`) set `HandleLidSwitchExternalPower=ignore`, then reboot. Turn
   off automatic suspend on AC in your desktop's power settings too; GNOME and KDE have their own.
   On a machine that only serves Breader, `sudo systemctl mask sleep.target suspend.target
   hibernate.target hybrid-sleep.target` rules out sleep entirely.

Then, on either:

3. Cloudflare Zero Trust › Networks › Tunnels › Create a tunnel › Cloudflared, named
   `breader-laptop`. Choose Docker and copy the token after `--token` → `TUNNEL_TOKEN`. Under
   Public Hostname add `api` · `breader.example` → service **HTTP**, URL **`api:8787`**.
4. Fill in `infra/.env`, then:
   ```sh
   chmod 600 infra/.env
   docker compose -f infra/compose.yml up -d
   docker compose -f infra/compose.yml logs -f worker   # "copy reloaded", then "worker running"
   infra/update.sh --install                            # pull new releases every 5 minutes
   ```
   `--install` adds a LaunchAgent on a Mac, or a systemd user timer on Linux, with lingering on so
   it runs before you log in. If it asks, run the `sudo loginctl enable-linger` line it prints.
   Each check also starts whatever in the stack isn't running while the API runs, or was left
   created and never started by an update that failed part way, so a tunnel left stopped or a
   failed migration is tried again every 5 minutes. A service you stop yourself stays stopped
   only while the API is stopped too.
   The tunnel starts with the API without waiting for it to be healthy: until the API answers,
   Cloudflare gets a 502 and the app asks the next server.
5. `curl https://api.breader.example/ready` shows `"role":"laptop"` and the copy's lag.

The update check also moves this checkout to the commit each image was built from (`follow` in
`update.sh`), then runs `up -d`, so a change to `compose.yml` or `update.sh` arrives with its
release. It only fast-forwards the branch checked out here (`dev`, as `ship.sh` ships from it), and
only to a commit on that branch's remote. Local edits, local commits or a branch without the release
stop it; it says why once in `update.log` and tries again each check. `sh infra/update.test.sh`
tests it (`SHELLS="sh dash bash"` for each shell).

### 8. The servers beside home

The laptop alone runs all of Breader. Two more servers run the same image with `ROLE=fallback`, both set
up below (*Azure, GCP and Modal*):

- **Azure** (`az1.`) is the fallback. It sleeps, and the AWS machine wakes it once the laptop has missed
  10 minutes (*Suwayomi on AWS, and the watcher*).
- **GCP** (`gcp.`) answers API calls for readers in the Americas, always on.

Each has its own list of settings to fill in: `infra/azure/.env.example`, `infra/gcp/.env.example`. Leave out
`S3_BACKUP_BUCKET`, `BACKUP_RECIPIENT` and `TUNNEL_TOKEN`: they make no backups. `NODE_OPTIONS` and
`MALLOC_ARENA_MAX=2` keep them small: Node's heap is held, and glibc keeps to 2 arenas, not one for each
thread. `npm run stack` runs a fallback too, held to 512 MB.

`CLIENT_IP_HEADER` tells a server where the reader's address is, for its rate limits. Behind a Cloudflare
tunnel (the laptop, GCP) it's `cf-connecting-ip`: Cloudflare sets that header itself and refuses a request
that brings its own (error 1000). Azure is DNS only, so there it's `x-forwarded-for`, whose last entry is
the address Azure saw. After setting up a server, check:

```sh
curl -s -H "authorization: Bearer $ADMIN_TOKEN" -H 'x-forwarded-for: 6.6.6.6' \
  https://az1.breader.example/admin/status | grep -o '"request":{[^}]*}'
```

`ip` must be your own address (`curl -s ifconfig.me`), not 6.6.6.6 and not a `10.…` address, which would
put every reader under one limit; `headers` lists what arrived.

Render (`fb.`) was the fallback until 2026-11-24. The app no longer asks it, and nothing here needs it.

### More servers and read copies

Any machine or service that runs the server image can be another server, and any Postgres can be a
read copy. Per region: a server, a copy, both, or neither. The primary (`PRIMARY_URL`) stays the
only writer.

A server: the settings in `infra/azure/.env.example`, with its own `PUBLIC_URL`. Add its address to
`VITE_API_SERVERS` and its deploy hook, if it has one, to `DEPLOY_HOOKS` (both in
`infra/.env.ship`), then ship the app. Give it a monitor on `/ready`.

A read copy: an empty database, reached through a session connection (not a transaction pooler).
On each server that reads from it set:

```
COPY_URL=<its address>   COPY_SSL=require (off for a local one)   COPY_NAME=<a name, e.g. its region>
```

Leave `COPY_NAME` unset on a copy that is also in the ThinkPad's `COPY_URLS` (below): both
feeders must call it the same, `user@host/database` from its URL, or the log is kept for a name
nothing reads, up to 14 days.

That server migrates the copy as it starts (trying again each minute until it works), loads it, and keeps it current from the primary's
`change_log` (`server/src/mirror/copy.ts`). It needs no superuser: replayed rows skip the triggers
through `breader.replay` (`server/drizzle/0031_copies.sql`). Several servers may share one copy;
one feeds it at a time (an advisory lock), and another takes over within 30 s if it stops. A laptop
with no `COPY_URL` reads from its own copy, which its worker feeds.

What reads from a copy (`server/src/db/reads.ts`): the session's library, file links, kept panels
and AI notes. Lookups that find nothing there ask the primary. Everything else, and every write,
goes to the primary. A reader who just wrote reads from the primary until the copy has caught up
past their write (cookie `brdr_wrote`, 5 minutes at most). A copy that hasn't caught up for 90 s
is skipped.

`change_log` is kept until the slowest copy has read it, for 14 days at most; a copy away longer
is dropped and loads afresh when back. To retire a copy, unset `COPY_URL` and, so the log isn't
kept for it meanwhile, `DELETE FROM feed_copies WHERE name = '<its COPY_NAME>'` on the primary.

### Azure, GCP and Modal (ADR 0004)

Each is optional. Leave one out by not creating it and not listing it in `VITE_API_SERVERS`
(Modal: not setting `ENGINE_FALLBACK_URLS`).

**Copies fed from the centre.** The ThinkPad's worker feeds every copy in its `COPY_URLS` (comma
separated, `COPY_SSL` for each) while it leads, so a copy stays current while its own server
sleeps. Each URL's user, host and database must match that server's `COPY_URL`.

**Azure.** One Container App in Southeast Asia (the free plan allows one environment a
subscription), asleep (no replica) when unused, two at most. `infra/azure/.env.sg` from
`infra/azure/.env.example`, then `sh infra/azure/deploy.sh sg southeastasia`; run it again to
update. Its address is `az1.`: in Cloudflare DNS a TXT `asuid.az1` with the app's
`customDomainVerificationId` and a CNAME `az1` to its address, **DNS only** (Azure's free certificate
renews only so), then `az containerapp hostname add` and `bind --validation-method CNAME`. Set
`CLIENT_IP_HEADER=x-forwarded-for`. Add it to the Google OAuth client and to `VITE_API_STANDBY` in
`infra/.env.ship`: the app asks it only while home is away, so it sleeps otherwise.
Its Suwayomi is `sh infra/azure/suwayomi.sh sg`. It fetches `suwayomi/start.sh` and `infra/aws/extensions.sh`
from GitHub at each wake, at the commit that was dev's newest when you ran it, so a later push changes
nothing there: run it again after a change to either. Its address goes in Azure's `SUWAYOMI_URL`
(`https://breader:<the password>@<its address>`). Its WebView is still off, so MangaFire doesn't read
there; what it uses of its 1.5 GB with it on hasn't been measured.

**GCP.** An e2-micro, Debian, IPv6 only (no public IPv4). Make a tunnel in Cloudflare
(`gcp.breader.example` → `http://localhost:8787`). Put its token on the VM without showing it
(`cloudflared tunnel token <name> | gcloud compute ssh <vm> --command='umask 077; cat > ~/tunnel.token'`;
`scp` fails over IPv6, so send files with `--command='cat > f' < f`), then on the VM:

```sh
sh setup.sh                                        # WARP, cloudflared, swap, Docker, infra/
cp infra/gcp/.env.example infra/gcp/.env          # and fill it in
docker compose -f infra/gcp/compose.yml up -d
sh infra/gcp/update.sh --install                   # takes each new image, as on the ThinkPad
```

It answers API calls alone: no manga, voices or panels, and no pictures (`JSON_ONLY`); its
`/health` says `jsonOnly`, and the build lists it in `VITE_API_JSON_ONLY` (a health check too slow to
answer in time once sent manga to it), so the app asks home or Azure for those. Add it to the Google OAuth
client and to `VITE_API_SERVERS` in `infra/.env.ship`. It counts its egress; at `GCP_EGRESS_LIMIT_MB` its `/health` says `egress.near`, the app stops
using it, and its standby stops. The standby feeds every copy in its `COPY_URLS` while the
ThinkPad's worker is quiet (90 s unheard and its lease lapsed), and hands back when it's heard.
It runs only with `COMPOSE_PROFILES=standby` in `.env`, while `COPY_URLS` lists a copy.

Every byte it sends counts, so it sends little when idle (about 86 MB a day before 2026-11-26):
WARP is connected only while `update.sh` pulls a new image and moves the checkout to it (`WARP_WHILE_PULLING`), and it pulls
only when `LATEST_FROM` (home's `/health`, over IPv6) names another release. The tunnel keeps one
connection, HTTP/2 to Cloudflare's IPv6 edge (setup.sh's `quiet.conf`), as QUIC pings 4 every
second. The API says how it is every 2 minutes (`SEEN_EVERY_S`), not every 30 s.

**Modal.** `pip install modal && modal setup`, then
`modal secret create breader-engine ENGINE_TOKEN=<a new token, also in that API's ENGINE_TOKEN>` and
`modal deploy infra/modal/engine.py`. Its address goes in `ENGINE_FALLBACK_URLS` on Azure alone,
never on the ThinkPad, so Modal works only while the ThinkPad is away. It's woken only for a job no other engine can take.

**The infra map.** The status page's Infra tab draws every server, copy and store, and how each
is doing. Each API server writes how it is to `server_seen` in Supabase every 30 s, so any server
can draw the map and nobody wakes Azure to ask. The AWS watcher's asks carry its count of misses
(`x-breader-watch`), and the server that hears them notes it. With `WATCH_KEY` set, a server believes
only an ask that shows it: put it in `infra/aws/.env` on the AWS machine first (`openssl rand -hex 24`), then
in each server's `.env`. After a change to `watch.sh`, pull it
on the AWS machine: `git -C ~/breader pull --ff-only`. R2 shows only where `POOL_MEMBERS` names it first.

### Suwayomi on AWS, and the watcher

A small machine on AWS (`infra/aws/`) does two things. Its **watcher** (`watch.sh`, a timer, every minute)
asks the laptop's `/health`; after 10 misses in a row it also asks each address in `WAKE_URLS` every minute,
which keeps Azure's API and its Suwayomi awake until the laptop answers again. It also runs a
**Suwayomi** with a login, behind a tunnel of its own (`sw.`), made for Render in October 2026. The app
hasn't used that one since 2026-11-24; it's left as a spare.

1. AWS, on the Free plan, region **Asia Pacific (Mumbai)**. EC2 › Launch instance: Ubuntu Server
   24.04 LTS, **64-bit (Arm)**, **t4g.small** (2 vCPU, 2 GB), your SSH key, 30 GB gp3, a public
   IPv4 address, and a security group with SSH only (the tunnel needs no open port). The plan's
   credits pay for it; upgrade the account before they or its six months run out, or AWS closes it.
2. Cloudflare › Zero Trust › Networks › Tunnels › Create a tunnel (cloudflared), named
   `breader-sw`. Public hostname `sw.breader.example` → `http://suwayomi:4567`. Keep its token.
3. On the machine, as `ubuntu`:
   ```sh
   curl -fsSL https://raw.githubusercontent.com/anubhav-qt/breader/dev/infra/aws/setup.sh | sh
   ```
   It adds 2 GB of swap, installs Docker, checks out `infra/`, and sets two timers: `extensions.sh`
   once a day, and `watch.sh` every minute.
4. Write `~/breader/infra/aws/.env` from `.env.example` (the tunnel's token, and a password from
   `openssl rand -hex 24`), and add what the watcher wakes, in quotes, with a space between:
   ```sh
   WAKE_URLS="https://az1.breader.example/health https://<the Azure Suwayomi's address>"
   HOME_HEALTH=https://api.breader.example/health
   ```
   Log in again so Docker lets you in, then:
   ```sh
   docker compose -f ~/breader/infra/aws/compose.yml up -d
   ~/breader/infra/aws/extensions.sh     # installs MangaFire, Weeb Central and Asura Scans
   ~/breader/infra/aws/watch.sh; cat ~/.breader-watch     # 0 while the laptop answers
   ```
5. An alarm that reboots the machine when it stops answering for 15 minutes (on the Mac, signed in
   to the AWS account, with the instance's id):
   ```sh
   aws cloudwatch put-metric-alarm --region ap-south-1 --alarm-name breader-sw-reboot \
     --namespace AWS/EC2 --metric-name StatusCheckFailed_Instance \
     --dimensions Name=InstanceId,Value=<instance id> --statistic Maximum --period 60 \
     --evaluation-periods 15 --datapoints-to-alarm 15 --threshold 1 \
     --comparison-operator GreaterThanOrEqualToThreshold --treat-missing-data missing \
     --alarm-actions arn:aws:automate:ap-south-1:ec2:reboot
   ```

Suwayomi may use 1.3 GB at most (`compose.yml`); past that only it restarts. The cap and the alarm came
after it took the machine down for 10 days (`docs/incidents/2026-11-09.md`). MangaFire turns AWS's
addresses away (Cloudflare), which is why the fallback's Suwayomi is on Azure, which it answers.

Its web page: `ssh -L 4567:localhost:4567 ubuntu@<its address>`, then http://localhost:4567 with
the login. After a change to `compose.yml` or `watch.sh`: `git -C ~/breader pull --ff-only`, and for
`compose.yml` the `up -d` again.

### 9. Cloudflare Pages

Workers & Pages › Create › Pages › a project named `breader`, production branch `dev`, custom domain
`breader.example`. `npm run ship` builds the app on your machine and uploads it, so Pages builds
nothing itself: Settings › Builds › Branch control, turn off automatic production and preview
deployments. Put `VITE_API_SERVERS=https://api.breader.example` (the laptop),
`VITE_API_STANDBY=https://az1.breader.example` (the fallback, asked only while home is away) and `VITE_SENTRY_DSN=<the DSN>` in `infra/.env.ship`, and sign in once with
`npx wrangler@4 login`.

The build writes `dist/_headers` (`frontend/scripts/siteHeaders.ts`): what the pages may run, show and ask,
that no site frames them, and the like. It names every server and bucket from the settings above, so a
new one is allowed by itself; anything else the app is to ask must be added there. `npm run preview -w
frontend` sends the same headers, so a build shows what they would refuse (the browser's console says so).

`frontend/public/404.html` makes Pages answer unknown addresses with a 404 instead of the app, so
the app's own places live on `/` (`#/read/…`, `?verify=…`), never on paths. `robots.txt` lets every
crawler in, AI ones too (the owner's choice, 2026-11-23), and `sitemap.xml` lists `/` and `/privacy`.
The `google-site-verification` tag in `index.html` keeps the Search Console property
(`https://breader.site/`, URL prefix), and `public/843f0dfa3440c7c76b9d86d0aff7f6e0.txt` is the
IndexNow key for Bing and others; both stay for good (`src/findable.test.ts` checks them).

### Edge cache for pages, covers, and catalog JSON

Pages, a source chapter's page count, covers, and shared read-only manga catalog JSON (Browse,
AniList, saved shelf, series, chapters, copies, places) are the same for every reader
(`shared/src/public.ts`). Browsers ask for them with no cookie (`isCookieFreePath`), and the API always
sends them `public` with `Access-Control-Allow-Origin: *` and no
cookie, shortens unasked or stale catalog answers to `max-age=15` while they refresh behind, and
sends every error `no-store`. Reader-specific tracker lists (`/v1/manga/lists/...`) and live or
streamed searches (`/v1/manga/search`) stay `private, no-store`. Cloudflare only caches by file
ending, and these addresses have none, so one Cache Rule makes them cacheable (ADR 0001, point 1).

1. Caching › Cache Rules › Create (or update) rule `public pages and covers`. Custom filter expression:
   ```
   (http.host eq "api.breader.example" and (
     starts_with(http.request.uri.path, "/v1/manga/chapter/") or
     starts_with(http.request.uri.path, "/v1/manga/cover/") or
     starts_with(http.request.uri.path, "/v1/manga/series/") or
     starts_with(http.request.uri.path, "/v1/manga/source/") or
     http.request.uri.path eq "/v1/manga/anilist" or
     starts_with(http.request.uri.path, "/v1/manga/anilist/") or
     http.request.uri.path eq "/v1/manga/saved" or
     starts_with(http.request.uri.path, "/v1/manga/saved/")))
   ```
   Cache eligibility: **Eligible for cache**. Edge TTL: **Use cache-control header if present,
   bypass cache if not**. Leave the cache key as it is (the query string is part of it, so
   `?saver=1`, `?size=`, `?lang=`, and `?q=` are kept apart). `/v1/manga/down` (copies down,
   `max-age=30`) stays out of the rule: a copy back up should be read again within seconds.
2. Caching › Tiered Cache: on, Smart Tiered Cache Topology (free).
3. Check: ask `/v1/manga/anilist`, `/v1/manga/saved/names`, and `/v1/manga/series/<id>/chapters`
   twice; the second answer says `cf-cache-status: HIT`, while `/v1/manga/lists/...` and errors stay
   `BYPASS` or `DYNAMIC`.

Done on breader.site 2026-11-07: the rule is `public pages and covers`, Tiered Cache is on.

A shared book's small cover (`/v1/shared/cover/<id>.webp`) needs no rule: Cloudflare caches the
`.webp` ending by itself and keeps it as its `cache-control` says (a week).

`az1.` is not cached this way: it is DNS only, so Cloudflare's cache isn't in front of it.

### The storage pool: readers' chapters in free buckets

Readers' chapters go in several free buckets, each on its own account, and the app reads them
from the buckets' CDNs first (ADR 0003, ADR 0004, `server/src/manga/pool.ts`,
`frontend/src/lib/cloud.ts`). The ThinkPad's keeper puts each library's 2 comics read most lately
(in 30 days), the chapter read to and the 25 after it; a regional server with `POOL_UPLOADS=true`
puts each chapter its readers fetched, where there's room. Any server asks the pool for a page
before asking the site, so the ThinkPad takes chapters others put there whenever it's up.

- The home bucket is first in `POOL_MEMBERS`: R2 `breader-pages` at `pages.breader.example`. Every
  chapter's index goes there, and a Suwayomi series' list.
- The others (Backblaze B2, Tigris, Fastly Object Storage) are each read through a CloudFront
  distribution in front of the bucket.
- Each bucket keeps under the owner's size, `POOL_<NAME>_MB`, which counts every other bucket on
  the same account too (measured once a day). `POOL_<NAME>_WRITES` caps a month's writes, only
  where set. When the pool is full, the keeper lets the chapters wanted least lately go; the
  ThinkPad still has them on its disk.
- `pool_chapters` in Supabase says which bucket holds each chapter. The keeper's line in
  `/admin/status` (`manga-keep`, `detail.cloud`) shows each bucket's room left.

1. R2 › Create bucket `breader-pages`. Its Settings › Custom Domains › connect
   `pages.breader.example`. CORS policy:
   ```json
   [{ "AllowedOrigins": ["https://breader.example"], "AllowedMethods": ["GET", "HEAD"], "MaxAgeSeconds": 86400 }]
   ```
   R2 › Manage API tokens › a token with Object Read & Write on `breader-pages` only.
2. Caching › Cache Rules › Create rule `readers' next chapters`: `(http.host eq
   "pages.breader.example")`, **Eligible for cache**, Edge TTL **Use cache-control header if
   present**. Its pages have no file ending, so without it Cloudflare asks R2 every time.
3. Each other bucket: a bucket that anyone may read, a key that may read and write it only, and
   a CloudFront distribution with the bucket as its origin, the managed `CachingOptimized` policy
   and a response headers policy that allows `https://breader.example` (CORS, GET and HEAD).
4. The pool's settings on every server that has it (`POOL_MEMBERS=r2,b2,tigris,fastly` and each
   one's `POOL_<NAME>_*`, `infra/.env.example`), then start the API again.
5. `VITE_PAGES_URL=https://pages.breader.example` in `infra/.env.ship`, then ship the app.
6. Check: after the keeper's next turn (15 minutes), `/admin/status`'s `manga-keep` shows
   `detail.cloud.chapters` above 0, and a page from a chapter in it opens from the pool in the
   browser.

### 10. Monitoring

UptimeRobot, free, every 5 minutes, alerts by email or Telegram:

| Monitor | Why |
| --- | --- |
| `https://api.breader.example/ready` | the laptop is reachable through the tunnel, and Supabase answers it (and stays active) |
| `https://gcp.breader.example/health` | the server for the Americas; `/health` alone, as every byte sent there counts |
| `https://sw.breader.example` | the AWS machine that watches the laptop and wakes Azure; 401 counts as up |
| `https://breader.example` | the app is up |

None on `az1.`: each ask would wake Azure and use up its free hours. `infra/ship.sh live` asks it at
every release instead. A server added to `VITE_API_SERVERS` gets a line here.

Add a heartbeat check with a 5-minute period and 5 minutes' grace, and put its URL in
`HEARTBEAT_URL`. The worker pings it only while the copy is less than a minute behind. So an alert
means the worker stopped, the laptop is off, or the copy is stuck. UptimeRobot heartbeats need a
paid plan at the time of writing; Healthchecks.io's free plan has them.

The status page, `https://breader.example/admin` (every server's `/admin` leads there), asks for
`ADMIN_TOKEN` and shows which server answered, how far behind the copy is, how full Supabase and R2
are, and when each worker job last worked or failed. It fits one screen: what needs you across
the top, then four panes that each scroll by themselves (the AI marker, health, accounts and music,
feedback); a narrow screen shows one pane at a time. Feedback is what readers send from Request a
feature / Feedback (in Settings, and under each What's new): newest first, each marked done here.
It lives in Supabase's `feedback` table, which the ThinkPad's copy doesn't keep.

## Day to day

**Shipping.** On `dev`, with everything committed and Docker running: `npm run ship`
(`infra/ship.sh`). It checks this machine is ready, runs type checks, lint and every test against
the local stand-ins, pushes, publishes a new panel model round, builds and pushes the server image,
migrates the primary, calls each deploy hook, builds and uploads the app, then waits until every
server and the app are on the new commit. It then asks each standby (`VITE_API_STANDBY`), which
takes the newest image as it wakes, which release it's on, and fails when one is over 14 days older (`STANDBY_DAYS`): run
`sh infra/azure/deploy.sh sg southeastasia`. `infra/ship.sh app live` runs only the steps named. No check runs on
GitHub: all of them run here. With `SHIP_RELEASES=on` in `infra/.env.ship`, the last step
makes a release on GitHub named by the day, from the commits since the one before.
A What's new note at the top of `frontend/src/features/news/notes.ts` goes in only after the owner
approves each line (ship.sh doesn't demand one): readers from before see it once, in a dialog over the library, and only once for an account, an address and a device (the
app asks `POST /v1/news/seen` first, `server/src/routes/news.ts`; an address is kept only as an
HMAC of it). A tab left open from before a release asks for files the
release took away (Pages answers those with the app's page): it reloads onto the new build, once
a minute at most (`frontend/src/lib/stale-build.ts`), and the service worker never keeps such a page
in place of a file.
The laptop picks the image up within 5 minutes. For those
minutes the servers can run different versions, and Azure for longer. So a migration only ever adds: a new
table, or a nullable column. Removals ship in a later release, once no running version reads them.
`/health` shows each server's `release` (the commit).

**Status.** The status page at `https://breader.example/admin` has it all on one page. From
a terminal:

```sh
curl -s https://api.breader.example/ready   # primary up, the copy's lag
curl -s https://gcp.breader.example/health  # /health alone: every byte sent there counts
docker compose -f infra/compose.yml ps
docker compose -f infra/compose.yml logs --since 1h api worker
tail infra/update.log
```

**Backups.** After 03:00 each night the worker makes two dumps: the whole copy (`breader-DATE`), and
straight from Supabase the small tables the copy never has (`primary-DATE`: given access,
readers' sources, approvals, asks, feedback, votes, the models' answers about books). Each is encrypted
to the backup key, kept 14 nights in the `backups` volume, and uploaded to `breader-backups/daily/`,
Sunday's to `weekly/` too. `server/src/db/kept.ts` says for every table which dump has it, or how it's
made again; a new table must choose.

**Backup restore test.** Every four weeks, after that night's backups, the worker restores dumps of both
into a scratch database, checks that every table came back row for row, and checks that the
night's backups in R2 match those on the laptop. It can't decrypt the backup itself (the key
isn't on the laptop), so that part stays a manual drill, below. A failure shows on the status page
and in Sentry.

**Old files clean-up.** Every hour the worker removes books removed more than 30 days ago, files no book has
used for 7 days (their space goes back to the library), upload links never finished after a day,
and key libraries unused for a year, with their files.

**Missing files check.** Once a day the worker lists R2 and puts back any file missing from it, from the
laptop's copy. A file missing from both makes the job fail every day, on the status page and in
Sentry, until someone looks.

**Old comics kept at home.** R2 is free up to 10 GB, so every hour the worker takes comics nobody opened for 14 days out
of it, once the laptop's copy of each is found whole (ADR 0009). One a reader opens is put back within seconds. The `files`
volume then holds the only server copy of them: never delete it, and copy it first when moving to another machine.
The status page counts them apart, as "On the ThinkPad".

**The marker.** The worker also runs the AI marker, as a process of its own that it starts again
a minute after a crash. It gives every book whose AI switch is on its voice marks, then its Revisit
notes, through NVIDIA's free API (`ai/procedure.md` › The marker). Its NVIDIA key comes in the
image, sealed with `ADMIN_TOKEN` (`ai/nvidia-key.enc`), so there's nothing to set up here; after
a new NVIDIA key or a new `ADMIN_TOKEN`, run `npm --prefix ai run seal` on a machine with both and
commit the file. If `ADMIN_TOKEN` ever leaks, a new one isn't enough: git keeps the files sealed with the
old one, so make a new NVIDIA key and new keys for the trackers' apps (`server/trackers-keys.enc`) too. Without a key that opens, it stays off and the status page says why. It keeps the
books it reads, and what it makes from them, under `ai/` in the `files` volume, never anywhere
else. It shows on the status page as "AI marker", which also says when NVIDIA refuses the key.
Each step, model call and digest piece is in the worker's log with its time, and anything that
keeps failing is said there until it works again. Stopped, it saves what it was doing within
Docker's 10 s (compose sets no `stop_grace_period`); the admin page shows it after the restart.
What it would start now, and its lines:

```sh
docker compose -f infra/compose.yml exec -e AI_WORK=/data/files/ai/work -e AI_OUT=/data/files/ai/out worker node ai/dist/marker.js --dry
docker compose -f infra/compose.yml logs -f worker
```

Never run the ai tools' `mark`, `mark-all`, `notes` or `marker` on another machine while it runs:
the same books would be done twice.

## When something breaks

What broke, how it shows and what to do: `docs/runbook.md`, a way back from a bad release too. Here are the
long ones it leads to.

**Moving the laptop.** Stop the old one before starting the new one. Two stacks at once would
both answer `api.` through the same tunnel, both run the nightly jobs, and each tell Supabase to
prune change records the other hasn't read yet, forcing reloads. On the old laptop:

```sh
docker compose -f infra/compose.yml down     # the volumes stay, in case you need to go back
infra/update.sh --uninstall
```

Then run step 7 on the new one with the same `infra/.env`: the tunnel token, heartbeat URL and
every secret come with it. Copy the file over something private (`scp`, or your password
manager), never chat or email. The worker rebuilds the copy from Supabase and downloads every file from R2.
GCP and Azure answer in between; expect one "down" email from the `api.`
monitor and one from the heartbeat, then two "up" emails. A lost laptop is the same, without the old one to
stop.

**Supabase is lost or corrupted.** If the laptop is running, its copy is seconds behind: books,
places, settings, accounts and files lose almost nothing. What only Supabase has (given access,
readers' sources, approvals, asks, feedback, votes) comes from last night's backup, so up to a day of
it is lost. With the laptop gone too, so is up to a day of everything.

1. Stop every server that writes. The app keeps working offline, and readers' changes wait in their browsers.
   - The laptop: `docker compose -f infra/compose.yml stop api worker`.
   - GCP, on the VM: `docker compose -f ~/breader/infra/gcp/compose.yml stop api` (and `standby`, if it runs).
   - The watcher, on the AWS machine: `sudo systemctl stop breader-watch.timer`, or it wakes Azure in 10 minutes.
   - Azure, which any reader's app can wake: `az containerapp revision list -n breader-api -g breader-sg -o table`,
     then `az containerapp revision deactivate -n breader-api -g breader-sg --revision <its name>` (not tried yet). It needs a working `az login`, which `TODO.md` still has open.

   The updaters leave a server alone while its API is stopped.
2. Take the newest `primary-DATE.dump.age` from `breader-backups/daily/`, or from the laptop with
   `docker compose -f infra/compose.yml cp worker:/data/backups ./backups`. Then make `breader.dump`. From
   the live copy, if the laptop is up:
   `docker compose -f infra/compose.yml exec -T mirror pg_dump -U breader -d breader --format=custom > breader.dump`
   Otherwise take the newest `breader-DATE.dump.age` from the same place.
3. Decrypt each backup where the key is:
   `age -d -i breader-backup.agekey primary-DATE.dump.age > primary.dump`, and the same for
   `breader.dump` if it came from a backup.
4. Restore into an empty database. Use a new project (step 2, then update the URLs in
   `infra/.env`, `infra/.env.ship`, `infra/gcp/.env` on the VM and `infra/azure/.env.sg`), or add `--clean --if-exists` to reuse the old one:
   ```sh
   docker run --rm -v "$PWD:/w" -e URL="<session pooler URL>?sslmode=require" ghcr.io/OWNER/breader-server \
     sh -c 'pg_restore --no-owner --no-privileges --exit-on-error -d "$URL" /w/breader.dump'
   ```
   Then the tables only Supabase has, into the same database (all of them or none; a row of a library that
   is no longer there is left out):
   ```sh
   docker run --rm -v "$PWD:/w" -e PRIMARY_URL="<session pooler URL>" -e PRIMARY_SSL=require ghcr.io/OWNER/breader-server \
     node dist/restore.js /w/primary.dump
   ```
5. Make the laptop's copy reload from the restored database, then start it:
   ```sh
   docker compose -f infra/compose.yml exec mirror psql -U breader -d breader -c "UPDATE mirror_state SET loaded_at = NULL"
   docker compose -f infra/compose.yml up -d
   ```
   The migrate step logs "moved the version sequence past restored rows and started a new sync
   timeline". This is expected. The first part stops new writes from looking older than restored
   ones. The new timeline tells every browser that the server lost changes, so each one sends
   everything it holds again: books, places, edits and files that R2 still has, which aren't
   uploaded again.
6. Once the laptop answers and its log says so, start the others: GCP's copy reloads the same way, then its API,
   then Azure and the watcher.
   ```sh
   docker compose -f ~/breader/infra/gcp/compose.yml exec copy psql -U breader -d breader -c "UPDATE mirror_state SET loaded_at = NULL"
   docker compose -f ~/breader/infra/gcp/compose.yml up -d
   ```
   Azure: `sh infra/azure/deploy.sh sg southeastasia` if its settings changed, then `az containerapp revision activate`
   with the same name as before. The watcher: `sudo systemctl start breader-watch.timer`.

**R2 is lost.** The laptop holds a copy of every file, in the same layout as the bucket, and the
worker's daily R2 check puts back whatever is missing. To do it at once, for a whole bucket:

```sh
docker compose -f infra/compose.yml cp worker:/data/files ./files
rclone copy ./files r2:breader-files --exclude 'ai/**'   # an rclone remote for R2 with the laptop token
```

This puts the comics kept only on the laptop in R2 too, which may pass the free 10 GB. They stay there until each is opened
and left again; the daily check alone leaves them out.

## Restore drill with the key

The worker tests every month that its dumps restore (see Backup restore test). A few times a year, prove
the rest by hand: that the backup key opens a real backup (both dumps have the same key; this opens the copy's). Without touching production:

```sh
age -d -i breader-backup.agekey breader-DATE.dump.age > breader.dump
docker run -d --name breader-drill -e POSTGRES_PASSWORD=drill postgres:17-alpine && sleep 5
docker exec -i breader-drill pg_restore -U postgres -d postgres --no-owner --exit-on-error < breader.dump
docker exec breader-drill psql -U postgres -c "select (select count(*) from libraries) libraries, (select count(*) from library_items) books"
docker rm -f breader-drill && rm breader.dump
```

The counts should be close to the live ones (the backup is from 03:00):
`docker compose -f infra/compose.yml exec mirror psql -U breader -d breader -c "select count(*) from library_items"`.
