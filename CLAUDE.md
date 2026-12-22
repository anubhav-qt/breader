# Breader

A reading app: books, manga, voices. Free to run ($0 hosting, one domain).

## Layout

- `frontend/` the app (React, Vite). Served from Cloudflare Pages.
- `server/` the API, the worker and the engine (Hono, Postgres via drizzle). One image, many roles.
- `shared/` types and zod schemas used by both.
- `ai/` the AI marker, panel model, voices tooling.
- `infra/` compose files, `ship.sh`, `update.sh`, and `README.md`: how production runs.
- `docs/adr/` big decisions. `TODO.md` small ones and later work.
- `docs/history/` the original designs (`backend-design.html`, `design-spec.html`) and finished research.

## How it runs today

- The ThinkPad runs everything behind a Cloudflare Tunnel (`api.breader.site`), launching `API_COPIES=4`
  API workers via `server/src/cluster.ts` (`cpus: 4.5`, `cpu_shares: 1536`; `engine` has `ENGINE_WORKERS=6`,
  `cpus: 6`, `cpu_shares: 1536`, ADR 0008). Shared pacing (`manga/pace.ts`), per-IP rate limits (`lib/http.ts`; an IPv6 home counts as one, logins too, `makeCount`),
  panel seats (`panels/seats.ts`), `readerAsked()` timestamps, and `seen.ts` watcher pings coordinate in Redis with local fallback;
  copy 0 alone runs background chores and periodic disk cleanup while all copies read/write `Disk`/`Archive`
  directly and followers tail `walk/shelf.jsonl`. Its updater (`infra/update.sh`,
  every 5 minutes; GCP's too) pulls each new image and fast-forwards its checkout to the image's commit (`follow`),
  so `compose.yml` changes arrive by themselves; `infra/update.test.sh` tests it.
- Sync hot paths: `POST /v1/sync/push` folds session validation and `read.put`, `time.put`, and simple
  `edit.put` (without `ai`) into one `sync_push_batch` PLpgSQL call (last written in `0056_series_marks.sql`, ADR 0007);
  other mutation types keep using the TypeScript transaction. `GET /v1/sync/pull` reads from `c.var.read`
  (`sync_meta` is fed via `0053_sync_meta_feed.sql`; `db/reads.ts` stays on primary until `mirror_state.fed`
  matches `FED` so a copy never serves a stale timeline before reload finishes) and falls back to primary if
  the library is missing or would require a `full` resync, so copy lag never causes a bogus reset.
- How far a reader has really read (`reading_states.mark`) only goes forward, by one rule written twice: `shared/src/marks.ts`
  for the app, `mark_later` in SQL (`0056_series_marks.sql`) for both push paths, kept alike by `server/test/marks.test.ts`.
  A book goes by its share read. A manga series goes by its chapter and page (`placeInSeries`), never its share: a chapter
  that comes out makes the same place a smaller share. A series' mark left behind by that before 2026-12-22 catches up
  as it's next opened (`outgrown`, `books/mark.ts`). Mark as finished on a series is a later reading (`finishedMark`).
- Shared read-only manga catalog JSON routes (`/v1/manga/anilist*`, `/v1/manga/saved*`, `/v1/manga/series/*`,
  `/v1/manga/source/*`) are listed in `shared/src/public.ts`: browsers ask with no cookie (`isCookieFreePath`)
  and the API always answers with wildcard CORS + `public, max-age=...` (`isPublicPath`; `max-age=15` when
  `Memo` returned an `@unasked` or stale answer via `trackRough` in `lib/cache.ts`; `lib/media.ts` checks
  explicit media paths). The admin Health tab's Self-Destruct button does nothing (`SelfDestructButton.tsx`). `NameIndex` (`manga/names.ts`)
  uses a Unicode-safe compressed Radix Trie with inline integer entry refs (exact prefix fast path `<= 3` chars,
  pruned Damerau-Levenshtein walk `>= 4` chars). Engine scheduling lives inside `server/src/engine/serve.ts`
  (`/v1/submit`, ADR 0008), with a `/v1/run` fallback in `server/src/engine/index.ts` for older engines without
  `info.scheduler` (e.g. Modal before redeploy).
- The fallback is Azure (`az1.breader.site`, `infra/azure/`) with its own Suwayomi, asleep until the
  AWS machine (`infra/aws/watch.sh`, every minute) sees the ThinkPad miss 10 minutes, then kept
  awake until it answers. The app lists it in `VITE_API_STANDBY` and asks it only while home is away.
  Render (`fb.breader.site`) and the AWS Suwayomi (`sw.breader.site`) are out of the app since 2026-11-24.
- Supabase (Mumbai) is the only writer. The ThinkPad keeps a copy fed from `change_log`
  (`server/src/mirror/feed.ts`, fed tables in `FED_TABLES`, `server/src/db/schema.ts`). Each copy
  keeps its place in `feed_copies`; `change_log` is pruned to the slowest (`server/src/jobs/chores.ts`).
- Any server may have a read copy, any Postgres anywhere (`COPY_URL`, `server/src/mirror/copy.ts`):
  it migrates and feeds it (one feeder per copy, an advisory lock; a failed migration is tried again
  each minute, `runCopy`). A reload sends the copy 1 MB of rows at a time (`piecesOf`, `feed.ts`), and a
  connection lost while in use fails its query, never the process (`makePool`). Reads that may come from a copy
  use `c.var.read` (`server/src/db/reads.ts`); writes and a reader's own fresh writes go to the primary.
- The fallback has 1 GB (`infra/azure/deploy.sh`; the stack's has 512 MB) and no Redis (`light` in `server/src/api.ts`): each kind of answer gets
  2 MB of memory (`memoryRoom`, `server/src/lib/cache.ts`), no daily prefetch, a small warm-up, and
  manga's answers kept in R2 under `answers/` so a restart reads them back (`server/src/lib/answers.ts`).
- The app knows every server (`VITE_API_SERVERS`, home first), times their `/health` and picks
  (`frontend/src/lib/servers.ts`, `frontend/src/lib/api.ts`); timeouts and gateway errors move to the next.
  A manga cover that fails to load asks its server once and, if it's away, loads from the next, once a server
  (`moveCover`, `lib/coverMove.ts`, `nextMangaServer`); a cover fetched as a picture moves on as manga does (`api.manga.raw`).
- Loaders are Doto dots (`components/dots.ts`): `Ring.tsx` waits (14 to 30 px,
  all rings in one frame), `Reveal.tsx` opens a book: the ring, and once a book that was waited for is in, the
  word "breader" written out before it opens (a quick open skips it). Less motion: still dots. A series' page
  shows its chapters coming as rows (`features/manga/ChapterSkeleton.tsx`). The reader's code loads with the book.
- The reader's notes that come and go (the AI's ready line, a plain note, the bar's question, the toast, the touch
  tip, the row's nudge) sit on one floor over the play row, under any box the reader opens, which never moves them;
  one moves only off another, sideways then up (`chrome/Notes.tsx`, `notePlace.ts`). A toast that waits for an
  answer ("You were reading in…") sits in the top line instead, over no words (`reader.css`). A page turn shows only the new
  notes. The ready line says each part once per book on a device (`useNowReady`, `features/ai/progress.ts`).
- The app opens offline (`public/sw.js`, built app only), a whole build kept at a time: a new one takes over once all its
  files are here (`scripts/appFiles.ts`, `lib/keepLoaded.ts`).
  A series' page downloads chapters to read offline (`books/kept.ts`): each row's button (download, ring while it comes,
  tick to remove, retry), or Select to pick many, Shift-click for a run (`features/manga/keep.ts`, `KeepButton.tsx`).
- A piece of the app that fails to load (an old build's file, a dropped connection) reloads the page,
  once a minute at most, and only then goes to Sentry (`frontend/src/lib/stale-build.ts`).
- Sentry never gets noise (`frontend/src/lib/noise.ts`: Outlook's link checker, Safari's "Load failed"), what fails
  while a page reloads onto a new build, or a lost database connection, which retries by itself
  (`server/src/lib/lostConnection.ts`; a crash is still sent). An OK answer that isn't JSON counts as offline (`api.ts`).
- Each library's 2 comics read most lately go in the public R2 bucket `breader-pages`, the chapter
  read to and 25 after it, put by the ThinkPad's keeper (`server/src/manga/cloud.ts`, ADR 0003,
  `docs/adr/0003-pages-in-r2.md`). The app reads pages there first (`frontend/src/lib/cloud.ts`),
  and a MangaFire series' list too while home is away. Free only: under 9 GB, 900,000 writes a month.
- The manga walk (`server/src/manga/walk.ts`, ThinkPad only, `MANGA_WALK`): whenever readers are quiet,
  it saves more series deeper in Browse's lists, never starting over (its place in `MANGA_ARCHIVE_DIR/walk`;
  the archive up to 100 GB there, `mangaArchiveMb`).
  A day: 1,500 Popular, 1,500 Top rated, 1,000 Updated, 1,000 Trending, then 18+ the same. Each as its
  sheet asks (`sheet`, `prefetch.ts`), AniList's page too; no pictures until read. After the 04:00
  prefetch the update pass (`manga-update`) fetches again what the sites updated. A Memo answer gone
  from the store but in the archive is given at once and fetched again behind (`lib/cache.ts`).
  Every series it saved that a site has goes on its shelf (`manga/shelf.ts`, `walk/shelf.jsonl`).
  It keeps each series' places with their copies measured (`manga:v1:places`, 60 days, by every place's id), the series
  walked before first (`fill`, `walk.ts`). A series' page reads them at once (`/manga/series/:id/places`,
  `/manga/source/:id/places`, only places the reader's sources would ask, `placesOf`) and shows the best copy before the
  search ends (`useCopies`' `kept`); a series read from there before every copy was measured moves to the best one from
  its next chapter (`onBetter`, `setRemoteUrl`).
  A copy whose site won't send its first picture is down for everyone (`manga:v1:down`, `server/src/manga/down.ts`,
  `GET /manga/down`): its pages fail at once (`manga_down`), and home's copy 0 tries one page an hour till it comes.
  A dead page whose list was asked within a minute fails at once, never asked twice (`LISTED_FRESH_MS`, `suwayomi.ts`).
  The app reads the next best copy instead (`readFrom`, `books/down.ts`), from the first failed page on this device:
  the reader swaps in place, no loader (`SWAP_COPY`, App.tsx), once, with one thin toast naming both (`useCopyDown`).
  A page that fails shows its loader and is asked again by itself (2 s, doubling to 30 s); readers never get Try again.
  What Browse, Sources, Public, Download, Revisit and Check couldn't get is asked for again the same way
  (`lib/keepTrying.ts`), its reason shown with a ring; what can't come says why, once.
- Coloured (`features/manga/coloured.ts`): a series with a copy of an edition in colour (`sharpestColour`) gets a switch on
  its page, in its ⋯ and four swatches beside Aa in the reader (coloured while on, `SWATCHES`), kept on this device per colour copy (`breader.coloured.v1`; each
  series' colour copy noted by its places' ids, `breader.colourCopies.v1`). Each grey page fades to the colour copy's page
  that looks the same, in its chapter of the same number (`reader/colour/`: `match.ts` small grey looks matched in order,
  `tint.ts`, `pictures.ts` drawn to the grey page's shape, so panels stay put); a page it hasn't got, or one in colour
  already (a cover, `colourShare`), stays as it is.
- Browse's search (`features/manga/Browse.tsx`, `findMore.ts`): the 3 closest the walk saved
  (`GET /manga/saved`, fuzzy, `manga/names.ts`: "yunna" finds Yuuna), a whole name alone at first,
  then 3 the sites find live, then Find more (3 and 3 more; a card on PC, a button on phones). The
  names under the box come only from the shelf (`/manga/saved/names`). A site's saved series was
  read in English (`SHELF_LANG`), so another language gets only the AniList ones (`readable`). Originals come first; a
  doujinshi or anthology shows only for its whole name typed over 90% right (`SIDE_CLOSE`,
  `namedWhole`, its "(Doujinshi)" or "dj" left out), saved or live (`wantedSide`, `find.ts`;
  MangaDex asks for them apart, first lot only). A oneshot is never one of a series' copies (`isOneshot`).
  Comics and series of no known kind are unknown (`knownKind`, `KNOWN_KINDS`, shared): never in Browse's lists, but any
  search by name shows them (`wantedKind`, `find.ts`; `names.ts`), with no Panels mode and no "Comic" label.
  A search by name asks every kind, then gives an unknown site series the kind its series is known by (`kinded`,
  `manga/index.ts`): another copy in the lot (`withCopiesKind`, shared), the walk's shelf (`kinds`, `shelf.ts`: a
  copy it saved, or a whole saved name of one kind), then AniList's lists seen (`kindNamed`); then drops kinds not asked.
  One still of no kind (never a comic) gets a guess, manga or strip (`guess` on its card, `manga/guess.ts`): what its site
  says (title, people, tags, description; weights in `manga/kinds.json` from `ai/kinds/train.py`), and on the ThinkPad
  its first chapter's middle pages, looked at behind the search one series at a time and kept 180 days (`manga/looks.ts`).
  Under `GUESS_BAR` sure it stays unknown. A guess never puts a series in Browse's lists or filters it out; Manga shows
  "Manga" and reads with Panels, a strip shows no kind and reads scrolled (`shownKind`, `readsAs`, shared). A series' page
  knows its kind as a search would (`known`, `sourceSeries`).
  One site's "X" and "X - subtitle" are two works, whatever else joins them (`listedApart`, shared): the model is
  told so and its groups checked (`withoutApart`), and a kept group joining them splits when a lot shows both
  (`joinedWrongly`, `manga/same.ts`). An AniList series found on no site is trusted so 6 hours (`ANI_NONE_FOR`,
  `manga/index.ts`), then looked for again; a Suwayomi listing no sites yet (starting) makes a search short.
- The ThinkPad's voices and panel model run in the `engine` service (ADR 0002,
  `docs/adr/0002-one-engine.md`, `server/src/engine/`). The API's scheduler hands it each job:
  reading aloud first, then panels. The server image is Debian (`node:24-trixie-slim`) for native ONNX.
  Every voice is Phonon (ADR 0005, `docs/adr/0005-phonon-voices.md`, `shared/src/speech.ts`),
  WebAssembly on one thread, the same code on devices and in the engine; letting go of it ends its worker.
  Each clip's first 30 ms fade in (`softStart`): Phonon starts every clip with a small click.
  English is Phonon 31M: 37 voices, the list shows 25 readers, the 12 character voices are for the AI cast.
  French, German, Spanish and Portuguese are Phonon 40m, a model each, 65 readers (ADR 0006,
  `docs/adr/0006-book-languages.md`). A book reads in its own language's voices: the `ai-langs` job
  (`server/src/jobs/langs.ts`) tells it from a few passages (`ai/tools/cli/sample.ts`, its stdout the JSON answer alone)
  into `library_items.lang`; play waits for it
  (`voice/lang.ts`); another language gets the browser's own voice if it has one (`voice/browser.ts`).
  When it can't be told (`und`: both models unreachable, `ModelsOffline` in `lib/tidier.ts`, or no
  words), the app asks the reader, kept on that device (`chrome/AskLanguage.tsx`); they change it in
  Read aloud's Language step or the book's ⋯ (`langByHand`, `gallery/LanguageField.tsx`).
  A PDF reads in Normal only and its reader never names Immersive (its pages are drawn: `setCanLight`, `voice/prefs.ts`; TODO.md).
  Every voice choice is kept per language (`voice/prefs.ts`). Models come from R2 `breader-models`
  (`infra/models.mjs`). No uploads. The player sets the speed.
  The engine runs a worker for each core but one; panels only as many as their threads fit.
  The admin page's Infra part shows the voice's speed there.
- The other golden sets (`evals/`, `docs/evals.md`): a book's language, 18+ books, same series, who says what. Any change
  to one of their prompts or models runs its set first and after (`npm run eval:lang` and the like); none has a baseline yet.
- The voice eval (`evals/voice/`, `docs/voice-eval.md`, `npm run eval:voice`): 25 cases said as the reader says them
  (`sentencesIn` in `reader/sentences.ts`, `inTwo`, Phonon, `framed` in `voice/frame.ts`), 3 runs each, graded by gaps,
  loudness and Whisper's words; `--against evals/voice/results/dev.json` lists what broke. Mac only. Any change to how
  Phonon reads runs it first. Ideas and measurements: `docs/voice-natural-research.md`.
- Keyboard shortcuts: Settings, Keyboard shortcuts (`features/keys/Shortcuts.tsx`, mouse devices only). Every
  key, grouped where it works; a reader changes any or adds more (`features/keys/bindings.ts`, `breader.keys.v1`,
  only the changed ones, kept through Log out). Logged in, they're the account's (`account_keys`, `routes/keys.ts`,
  `features/keys/account.ts`): a login takes the account's, or gives it the device's when it has none; each change goes
  up (one not sent yet is marked with its account; keys for actions an older app lacks go back as they came). A key another action has where both work is refused (`holdersOf`); Reset leaves such a key where it is.
  Page keys share with reading aloud, and with a book's actions only the arrows, Space and the like (`PAGE_OWN`).
  A combo is Shift, Alt or Mod held with one key; Mod is Cmd on a Mac, Ctrl elsewhere; Shift and a letter no action has
  works as the letter (`keyOf`). Handlers ask `isKeyFor`/`actionOf`, never a key by name; Esc, 0 to 9 and media keys
  stay fixed. The guide shows the current keys.
- Search and screen readers: `index.html` carries the empty library's words for crawlers that run
  no script, hidden where scripts run so readers never see them flash (kept equal to `features/guide/cards.ts` by `src/findable.test.ts`), plus the
  description, canonical and link-preview tags (the wide `public/og.png`, 1200x630). `public/404.html`, `robots.txt`, `sitemap.xml`:
  `infra/README.md`, Cloudflare Pages.
- The admin page (`frontend/src/admin/`, `Admin.tsx`; `/admin.html?demo` on a pretend server): Breader's black only,
  one top bar picking a part (Marker, Health, Accounts, Feedback, Infra, Sources; `?part=`), the part alone in one big
  rounded panel. Each part's name has a tiny raised mark (`marks.ts`): Marker the books worked on and waiting, Feedback the
  open ones, Sources those to pick plus trackers asked (99+ at most); a red dot on Health, Accounts or Infra when something's
  wrong. Feedback and sources lists are asked every minute and after each change here (`lists.ts`). A part's top stays put and
  only its list scrolls (`.adm-fill`, `.adm-scroll` in `admin.css`; Health and Accounts only side by side).
- The admin page's Infra part (`frontend/src/admin/Infra.tsx`, `infraView.ts`) maps every server,
  copy and store. Each API server says how it is every 30 s (GCP 2 min, `SEEN_EVERY_S`) in `server_seen` (`server/src/lib/seen.ts`);
  any server reads it back with `feed_copies` and the pool's tables (`server/src/lib/infra.ts`), so
  Azure is never woken to ask. The AWS watcher sends its misses in `x-breader-watch` on each ask, believed only with `WATCH_KEY` where set.
- Readers send requests and feedback from the app (`frontend/src/features/feedback/`,
  `server/src/routes/feedback.ts`); they show on the admin page (`frontend/src/admin/`). Working and
  Done (with the admin's one line) tell the library that sent it, or the browser with no library by
  its sender id (`feedback.sender`, `features/feedback/sender.ts`), once each: a thin toast, and the
  What's new dialog (`features/feedback/replies.ts`).
- Every marker stage runs on NVIDIA: Nemotron 3.5 Super VL first, tried again, then Nemotron 3
  Ultra (the admin picks per stage, NVIDIA only). Codex (`gpt-6.1-terra` at medium, through the
  worker's CLIProxyAPI, `ai/tools/proxy.ts`; the proxy never cools Codex on its own usage count, a
  `usage_limit_reached` is only that call's answer, `request-scoped-errors` in `jobs/cliproxy.ts`)
  is the backup: once every NVIDIA model is down it keeps the calls 10 minutes, then NVIDIA is asked
  again (`ai/tools/backup.ts`, `balancer.ts`, `harness.ts`). Each model's backoff is one for the
  whole worker (`ai/tools/cooling.ts`): doubling, jitter, 15 minutes at most (Retry-After too); on
  too many requests the other model takes the calls at once. Calls out together that fail count
  once, and only an answer to a call asked since the last failure clears it. NVIDIA takes 12 calls at once, both models and the harness together
  (`ai/tools/places.ts`); Codex is not counted. Codex leads research and gathering a soundtrack, NVIDIA behind it
  (`CODEX_STAGES`, `shared/src/admin.ts`); downloading the tracks is code. Casting the voices tries
  the first model 3 times, the second twice, then Codex (`LEADS`, `ai/tools/casting.ts`), from the
  book's language's voices only (`castLang`).
  A first and second saved before 2026-11-28 reset to Super VL, then Ultra (`MODELS_ROUND`). NVIDIA searches the web
  through SearXNG (`SEARXNG_URL`), Codex with its own `web_search` on `/v1/responses`
  (`ai/tools/web.ts`). Plan and decisions: `docs/codex-plan.md`.
- The server's small book jobs (filling in books `jobs/fill.ts`, covers, languages, 18+) ask Codex's
  `gpt-6.1-terra` at medium first, NVIDIA's Super VL as the backup for 10 minutes when Codex is down,
  on the ThinkPad only (`server/src/lib/tidier.ts`). On NVIDIA a low job has its thinking off.
  Manga's (joining a search's copies `manga/same.ts`, checking Browse's tabs `manga/curate.ts`) ask
  NVIDIA alone (`makeTidiers`: the two share 2 calls at once), and only for a reader: the walk, the
  prefetch and the warm-up ask no model (`withoutModels`, `lib/unasked.ts`) and go by what's kept. A
  cached answer made that way, or with the model too slow (`modelMissed`), is redone behind the next
  reader to ask for it, from the store or the archive (`@unasked`, Memo in `lib/cache.ts`); a page of
  AniList's list, 3 at a time (`regroupBehind`, `manga/index.ts`).
- The library (`gallery/Gallery.tsx`), books and manga alike: Recent's heroes (`Hero.tsx`; 1 on phones, 2 from 720px,
  3 from 1180px, `recent.ts`), each filling in patches as it's read (`blots.ts`) with its cover's colour (`coverColour.ts`: its
  edges count more, kept per cover in `breader.coverColours.v1`) unless the reader picked one (`ownColor`; From the Cover in the ⋯ clears it). A book's
  cover counts only once it's checked (`shownCover`). Below, one heading is a dropdown (`Groups.tsx`, `shelving.ts`):
  books by Series, Status, Genre or Date, manga by Status, Genre or Date, kept per library on this device, each group a row that scrolls sideways (`Row`, `Shelves.tsx`); a manga's
  status is its list status (`edit.status`), else how far it's read. The magnifier beside it filters by title, Recent's too.
  Blank series and genres are guessed (`gallery/fill.ts`), kept until a name, a genre or the order changes, not on each saved place.
  A hero's title wraps only between words, in as many lines as fit (4 at most): a word too wide shrinks the title to fit,
  down to 16px, then breaks (`titleFit.ts`, measured in `Hero.tsx`). Under 360px the card is 200px tall, the title 22px.
  It shows its first 5 words and an ellipsis (`firstWords`); the pointer's hint and screen readers get the whole name.
- Places: each has an address (`lib/route.ts`, `lib/useRoute.ts`): `#/shared`, `#/public`, `#/public/<short id>`, `#/browse`,
  `#/manga/<id>`, `#/read/<id>`; Personal has none. Back steps through them, and each history entry keeps the shelf it was on (`Kept`).
  A reload keeps the library Shared shows, for that tab alone (`data/shownLibrary.ts`); a new tab opens at the default.
- Small buttons under a finger are grown to 44px, unseen, in `styles/touch.css`: a new small button goes in its list.
- Covers: outside Recent, every book and manga is the same cover card (`gallery/CoverCard.tsx`):
  a drawn one when it has no cover, buttons on top, how far and its name at the foot. Only covers
  (Settings, on by default, this device) hides how far and the name, but for a drawn card's name.
  A series' stack shows the cover of the book it stands on (`nextIn`, `gallery/series.ts`): the one the
  reader is at, or the first in a shared library. Covers load as their cards come near
  the screen (`useCover`, `data/cover.ts`): the reader's own from this browser, shown together (each showing goes
  through the whole library), someone's shared ones 4 at a time; a manga series' from its site, as in Browse.
  A sharer's cover comes small (600x900 WebP, `GET /v1/shared/cover/<id>.webp`, `routes/shelf.ts`), public and kept
  a week, so Cloudflare holds one copy for every device (cached by its `.webp` ending, no Cache Rule).
  A reader's uploaded book shows a new cover only once the model said it's really that book's
  (`server/src/jobs/covers.ts`, once per image in `cover_checks`, marked as `library_items.cover_ok`;
  `shownCover`, `frontend/src/data/library.ts`). Covers from before the check (`cover_waits` null)
  show until a no; `coverOk` on the wire is true, false (waits or no) or left out (old). Only a cover a device
  found and sends waits there; one it fetches keeps the server's word (`withCoverKept`, `data/library.ts`). Manga (uploaded too), samples and previews aren't checked.
  Covers go at 512px, behind the server's other model calls (`later`, `lib/tidier.ts`); one with no answer waits 6 hours.
  50 a run, every 30 minutes, or a minute after a full run the model answered in.
- A book too long for a model is cut to fit it: the parts nearest the one being worked on, by the
  share the model's refusal names (85%, the rest for the answer), or by half when it names none, kept
  per model and book on disk for the next calls and restarts (`ai/work/fits.json`, `ai/tools/fits.ts`; `fitOf`,
  `ai/tools/nim.ts`). A body over 24 MiB is cut before it's sent (`MAX_BODY`). A call takes its place on a model in
  the same tick it's picked, and builds its text only once there's memory for it (`ai/tools/memory.ts`): while the
  heap is over 60% full it waits for a call out to end. Why: `docs/large-books-plan.md`, Phase 0.
  An answer cut off at its longest twice is asked a size smaller. A part is asked for with its quotes'
  numbers listed (`quotesAsked`, `ai/tools/mark.ts`), plain slips are put right in code (`mendPart`, `marks.ts`),
  fix calls take 8 parts and answer with only what's missing or wrong (`fixSome`), and what's left is closed in
  code (`closePart`: bad lines go, a quote no one was found for is unknown), so no slip fails a book. One
  part's marks are checked alone (`validate`'s `only`): checking all of them for each part froze the marker.
  Whole-book steps (cast pass, music plan, Revisit entries and review) read the book's digest then:
  notes made in order, as many parts at a call as fit, each with the notes so far (`ai/tools/digest.ts`,
  `digest.json` in the book's folder, carried on after a stop). Settling unsure marks takes the parts that
  hold them, in calls that fit (`settleCall`, `ai/tools/mark.ts`). After the two settle passes, a line
  still unsure keeps its best guess without its `?` (`acceptGuesses`, `withoutDoubt` in `marks.ts`), so
  `check --final`'s 3% limit can't fail a book on every try (Freaks: one line in all, 100% unsure).
  Music and Revisit notes are guarded the same way: an answer mostly of lines in no shape is asked again (`ai/tools/garbled.ts`), near
  lines and style slips are put right in code (`parseCues`, `ai/tools/notesMend.ts`), fixes go 20 entries at a call, an entry or part
  sent back short only patches what it had, and what's left is closed in code (`goodLines`, `clear`, `notes.ts`).
- A book with marks on the server is never marked again (`needs`, `ai/tools/marker.ts`), wherever they were made.
  A new file of a marked book is marked once (`ai/tools/twins.ts`): a model names the marked books with its title (Codex
  first, any language), one whose chapters read word for word for 90% of its words is its twin (a translation never is),
  and the twin's marks, cast, voices, notes and music carry over; only parts with new words are marked (`carried.json`).
  A book stopped halfway still takes them; none found is kept (`twin.json`); Redo marks it anew (`dropCarry`).
  A reader's first book (`firstBooks`) gets its music and notes beside other books' marks (`gateOf`).
- The AI marker cuts someone else's words quoted inside a line into their voice (`nest`,
  `ai/tools/marks.ts`) and rereads lines whose speech tag names someone else (`ai/tools/tags.ts`).
- The marker's health, apart from its live view (`shared/src/health.ts`): it beats every 10 s
  (`ai-marker-beat`: calls out with what streamed back, counts only; what keeps failing; event-loop
  delay; `ai/tools/health.ts`), the worker says how its process is every 30 s (`ai-marker-process`,
  `server/src/jobs/marker.ts`, a crash named by its error output's line, `crashLine`, with its last 20 lines and
  Node's report of the memory it filled, `markerReport.ts`), and on SIGTERM or a crash it saves each book's step, log and calls
  (`ai-marker-stop`, on disk first in `last-stop.json`, sent at the next start). The admin page tells
  frozen, stopped, worker silent, can't report and long calls apart (`frontend/src/admin/health.ts`).
  Its Stop call button ends one call (`POST /admin/calls/stop`, `stopCall`, `ai/tools/jobs.ts`): its model cools
  and another is asked. The beat carries the heap, said from 80% full.
  Each step, call and digest piece logs its start, end and time (`trace`, `ai/tools/jobs.ts`); text
  into job_runs is made safe for Postgres (`jsonFor`, `server/src/jobs/runs.ts`). Docker gives 10 s to stop.
  A stop ends every wait at once (`waitFor`, `ai/tools/jobs.ts`) and never closes parts in code. Files are
  written whole or not at all (`writeText`, `lib.ts`); `book.json` last, as it says a book is fetched.
  Each start makes any file the book's work needs that's missing (`openBook`, `startFiles`, `fetch.ts`).
  Redo step clears the step the book was on when asked (`Job.redo`, `undoStep`, `marker.ts`): the cast
  starts afresh, a long book keeps its digest. Commands are read before settings (`control.ts`).
- Public feed: a library made public (`libraries.public_at`, Shared's list, the globe) shows in
  Public (`GET /v1/shared/feed`, `frontend/src/features/shared/PublicFeed.tsx`). Its feed token only
  reads (`publicToken`, `server/src/lib/shelf.ts`); only an owner or a made-to-share key holder flips it. One with no name shows as
  its short id's shared library (`publicTag`, the id's first 6 characters; `feedName`, `features/shared/facts.ts`).
  Renaming a library of the reader's own, in Shared's list or in Public (`renameLibrary`, `data/shelf.ts`) names it
  everywhere: their own by the synced setting, one made only to share by `POST /v1/shared/name`.
  On phones (up to 720px) the Personal | Shared | Public switch is one button that opens the other two
  (`frontend/src/components/LibraryPick.tsx`).
- 18+: one switch for books and manga in Personal, Shared and Public, always the first icon at the top right
  (`components/AdultSwitch.tsx`, `lib/adultShown.ts`), on by default, kept on this device. Off hides
  18+ books and series on all three; in Public every library with one on that shelf (`adult` and
  `adultBooks` in the feed, `onFeedShelf`). On Browse the icon is Browse's own 18+, the same as the dot
  under its search: turning either on asks Mixed or Only 18+. The mark is `library_items.adult`. A
  series': the app sets it as it adds one, `jobs/adult.ts` (`manga-adult`, the ThinkPad) asks MangaDex
  or the source for the rest and again each month (`adult_at`). A book's: `jobs/adultBooks.ts`
  (`ai-adult`) asks the tidier (Codex Terra at medium) from its title, author and a few passages, once
  per file (`book_adult`), a few seconds after it comes in. A reader marks any card of theirs 18+ or
  not in its ⋯ (`edit_adult`, `edit.adult`, false kept), over both; shared libraries and copies show
  the sharer's. A series in Personal or Shared opens its page whatever Browse's 18+ is (`kept`, `MangaPage.tsx`).
- Saving from Public makes the reader's own copy (`libraries.copy_of`, `POST /v1/shared/copy`): it takes in
  what the original adds (`copied_books`, fed) and keeps what it loses. To change the original the reader
  asks (`/v1/shared/ask`, a note up to 500 characters); the owner answers under that library in Shared's
  list (`/v1/shared/answer`: yes, no, take back), and a yes is a grant of their own (`library_grants`,
  `grantToken`, access `grant`): add and remove only, never the key, the public switch or a rename.
  The ask and its yes are for the asker's own library (`asker_id`): others with the copy's key only read.
  Saved again, the reader gets the copy they asked from back. Taken out of Public, every yes and ask on
  it ends; copies keep what they have, and only its key holders change it.
  Anyone who may change a library takes books out (`/v1/shared/remove`, Select then Remove).
- Add to (`frontend/src/features/add/AddTo.tsx`, sums in `places.ts`): one ticked list of every library
  the reader may change, opened from a card's ⋯ (Libraries), Select, the plus on someone else's card, or a manga's page
  (`openSeriesAddTo`, App.tsx: a series not in My manga goes in as Personal is ticked).
  A tick puts the books in at once, an untick takes them out. A reader's own unshared upload may go into
  a library they may change (`library_items.from_uploader`, `/v1/shared/add`). A tick goes now or shows its error; an untick fetches the library first. A Public row's book cover opens its window (`features/shared/PublicBook.tsx`: Read, Add to, In Personal), a manga its chapters; Read makes a copy here, not shared.
- Audiobooks are made on readers' devices only, in Phonon (`MAKER`, `audiobook/made.ts`); old
  Piper and Kokoro ones still play. The server never makes them.
- Reading aloud and finding panels run on the reader's device when it can
  (`frontend/src/features/reader/able.ts`, checked as a book opens, nothing sent). Only a device too
  weak for one uses the server for it, by itself. Two switches: phones and tablets get Read on
  server in the voice sheet, on by default (`readsOnServer`, `voice/prefs.ts`); every device that can
  find panels gets Panels on server in Aa, in the Panels layout, off by default (`serverPanels.ts`).
  Panels are found ahead only in the Panels layout (`pagesAhead`); elsewhere only on a tap to zoom.
- Kept panels (`page_panels`) from an earlier model round move to `page_panels_archive` as the API
  starts (`archiveOlder`, `server/src/panels/kept.ts`), so readers get only the live round's.

- The owner's accounts (`SPEECH_EMAILS`) get thumbs in the Panels layout: on a panel (`panel_votes`)
  and on the page whole (`page_votes`), also on a page the model gave no panels for
  (`frontend/src/features/reader/panelVotes.ts`, `server/src/routes/panels.ts`). Panel votes in
  Settings turns them off and on, on that device. Panel votes only check a round, by their own
  corners; page votes are to learn from (`ai/panels/README.md`, The owner's votes).

- ADR 0004 (`docs/adr/0004-multi-cloud.md`), live since 2026-11-24 in part: the Azure API
  (`az1.breader.site`, Southeast Asia, `infra/azure/`) and its own Suwayomi are standby, asleep
  until the AWS machine's `watch.sh` sees the ThinkPad miss 10 minutes; the app asks
  `VITE_API_STANDBY` only while home is away. Modal is the engine on call for Azure alone.
  GCP (`gcp.breader.site`, Oregon, `infra/gcp/`) is in `VITE_API_SERVERS` for the Americas: an
  e2-micro, IPv6 only, WARP on only while `update.sh` pulls a new image, one HTTP/2 tunnel
  connection (egress counts: `infra/README.md`, GCP), API calls alone (`JSON_ONLY`, no manga, voice or panels; its
  `/health` says `jsonOnly`, the build lists it in `VITE_API_JSON_ONLY`, and a `manga_off` answer marks a server so too,
  `movesOn` in `lib/api.ts`; the app asks home or Azure for those), egress counted, a standby
  feeder (run only while `COPY_URLS` lists a copy). Not set up yet: the storage pool over R2, B2, Tigris and Fastly (`POOL_MEMBERS`,
  `server/src/manga/pool.ts`). The app skips a server whose `/health` says `busy`, never uses one
  near its egress limit, and asks the next server for the voice and panels when home is away.

## How it holds up

Rules a change must keep; the whole of each in `docs/holding-up.md`.

- The library on this device: a failed read is never an empty library (`lib/store.ts`); the last places are kept as the page closes (`data/lastPlaces.ts`).
- Each sync call names the library the browser holds, and another one's session is refused (`checkHeld`, `openOwn`); an upload that's stuck waits while the rest go on (`waits`).
- A login merges a key library by the sync's rules (`lib/moveLibrary.ts`); a new column naming a library must be decided in `LIBRARY_COLUMNS` (a test fails otherwise).
- Cut text with `cutText` (`lib/cutText.ts`), never `slice`: half an emoji stops a sync.
- A new table says how it comes back after a loss in `KEPT` (`server/src/db/kept.ts`), or a test fails; restoring: `infra/README.md`, Supabase is lost.
- A new outside host the app asks goes in `frontend/scripts/siteHeaders.ts` (the build's security policy), or the browser blocks it.
- Books are unpacked only by `books/archive.ts` (limits); the marker opens each in its own process (`ai/tools/cli/open.ts`). A file the parsers import from outside `books/` also goes in `server/Dockerfile` and `.dockerignore`.
- An address from outside is asked only through `manga/address.ts` (series) or `ai/tools/publicweb.ts` (the AI's pages).
- Each Suwayomi is on its own network behind a relay; each service lists the settings it gets (`infra/compose.yml`); going back: `infra/ship.sh rollback <commit>`.
- With a key set, only images signed by `ship.sh` run (`update.sh`, `infra/README.md`, Signed images); a script fetched as it runs is named by a commit, never a branch.
- A request waits 15 s for a database at most (`REQUEST_MS`), a job uses `patient()` (`db/client.ts`); `database_away` moves the app to the next server.
- A batch entry ("Ch.1-7") counts as all its chapters (`manga/ranges.ts`); a search says `short` (a source didn't answer) and `closest` (near names).
- A dialog or page of its own goes in a `Piece` (`components/Boundary.tsx`), loaded late with `lazyPiece`: broken, it closes alone.
- Play waits 20 s for a book's language at most, then asks (`voice/lang.ts`). Right-to-left books only scroll (`onlyScrolling`).
- A new write that mustn't happen twice goes in `ONCE` (`lib/api.ts`) and through `once` on the server (`lib/once.ts`): the app sends a slow one to the next server too.
- GitHub runs every check on each push (`.github/workflows/ci.yml`); `npm test` covers the server, app, marker and infra.
- `npm run test:browser` (`e2e/`) walks the built app as a reader would; a change to the reader, sync or login runs it.

## In progress

- AniList and MyAnimeList import (branch `feat/trackers`; picks and mocks in the owner's memory, trackers):
  a reader's public list read by user name, no login (`GET /manga/lists/:tracker/:user`, `readerList` in
  `manga/anilist.ts` and `manga/mal.ts`, MAL with `MAL_CLIENT_ID`; an AniList 403 means a private list
  there only, elsewhere AniList away, `refused`, never kept); a MAL series' AniList card, 50 ids
  at a time (`GET /manga/anilist/mal`). A series' list status is a reader's edit (`edit.status`,
  `library_items.edit_status`). The app's import (`frontend/src/features/lists/`): + Add's Lists or the
  empty Manga shelf's Import list; series come in 3 at a time with Rise in (`bringIn.ts`), sure when
  MangaDex links the tracker page, else dashed; dated by the list (`at`), opened at the chapter after the
  last read (`place.ts`, `opensAtMark` in `books/mark.ts`).
  MangaBaka has no list by user name: Import list's MangaBaka reads the list of the account linked to the library
  (`GET /v1/trackers/mangabaka/list?page=N`, MangaBaka's v2 list a page of 100 at a time with the `next` page, `listPage`
  in `trackers/sites.ts`; an older app without `page` gets the whole list till its request ends, `wholeList`). The app
  brings it in lot by lot as pages come (`listInPages`, `lists/pages.ts`), however long. Each series carded by its
  AniList id, else its MAL id (`trackers/bakaList.ts`, AniList `byIds`), sure only by its AniList card, and keeps
  its MangaBaka id. Not linked, the
  dialog's Link starts MangaBaka's login there and comes back to it (`startLogin`'s `from`, `backTo`, `trackers.ts`).
  The app keys reach production sealed in the image (`server/trackers-keys.enc`, `trackers/sealedKeys.ts`, `npm run seal-trackers -w server`).
  Connect Trackers (Settings, `ConnectSync.tsx`): AniList, MAL and MangaBaka, each site's own OAuth login in the
  same tab, back at `/anilist`, `/mal` or `/mangabaka` (`anilist.html`, `mal.html`, `mangabaka.html`, `loginBack.ts`), the
  server swaps the code (`routes/trackers.ts`) and keeps the tokens sealed in `tracker_links` (`trackers/links.ts`),
  per library. Disconnect forgets them, and ends a MangaBaka login on MangaBaka too (`revoke`, `trackers/sites.ts`).
  A series' MangaBaka id is found by its AniList or MAL id, again each week while none (`bakaToFind`, `run.ts`); a save
  keeps it unless the AniList or MAL id changed (`saveSeries`, `trackers/series.ts`). MangaBaka's refresh token works
  once: a renewal holds the link's row (`renewHeld`, `links.ts`) and takes another's fresh renewal if there is one.
  A 403 on one series (`SeriesRefused`) is kept as sent, like a missing one; only the profile and list break a login.
  A tracker not offered is asked for by name under the sites (`components/Request.tsx`, `POST /v1/trackers/ask`,
  `tracker_asks`, `trackers/asks.ts`) and shows as Requested; the admin page's Sources part lists them under Trackers
  (libraries, first and last asked), Done clears those ticked, and Sources' mark counts them (`trackerAsks`). Switches Sync, Auto Sync, Sync all, Sync 18+ are synced settings (Sync on turns Auto Sync on, `withSwitch`):
  Auto Sync sends a series as it's read further (off: Sync now), Sync all adds a series not on the list (off: only those on it).
  A series is kept off them by its own Sync to connected trackers, in its ⋯ and on its page (`edit.track` false, `edit_track`). `trackers/run.ts` (every minute,
  the ThinkPad or `TRACKER_SYNC`) writes each series' chapters and status (`plan.ts`, never lowers a list) by its
  ids in `tracker_series` (from the import, else `ids.ts`). Sync now looks at every series once, over as many runs as a
  site's pace takes (each series' `sent` says the ask it was looked at for, `asked`). A series a site fails for rests,
  2 minutes doubling to an hour, so the others get their turn, and holds up Sync now 3 tries at most (`Rests`, `rests.ts`);
  a site only too busy (`SiteBusy`) rests nothing. With nothing sent yet (a new login), the list's own entry stands in (`heardOn`).
  A paused, dropped or planned series is set to reading once a chapter more is read (`readOnStatus`, `lists/place.ts`).
  One found by name alone is unsure (dashed) and never
  syncs until Check (`CheckList.tsx`, `PickSeries.tsx`, `POST /v1/trackers/checked`). A login the site takes back
  is marked broken until the reader connects again; its chain button drops it. A series an import found and a
  Check ride the sync's outbox with their books (`tracker.put`, `tracker.checked`, `sync/apply.ts`); the unsure list
  follows the server but keeps what's still waiting there (`reconcile`, `importState.ts`), and one import runs at a
  time on a device (a lock in localStorage, beat every 5 s). The list is read only once the library is ready, so a
  starting tab never wipes it (App.tsx). The "N to check" toast closes once nothing is left to check, in any tab
  (`nothingToCheck`, `importState.ts`). Check is also in a dashed series' ⋯; Not it merges into
  a series already in My manga (`furtherOf`); Discard has Undo. Mark as finished sets `completed` on the lists
  (`finishedStatus`); a mark in an extra with no number says the chapters read before it (`ReadMark.chapters`).
  Not built yet: the series page's Import.
- ADR 0001 (`docs/adr/0001-four-servers.md`): 4 servers, regional read copies, edge-cached
  pages, the app picks the server (no Worker). Point 1 built: pages and covers are public
  (`shared/src/public.ts`), skip CORS, sent with no cookie; errors are `no-store`. Live since 2026-11-07, kept by a
  Cloudflare Cache Rule (`infra/README.md`). Points 5 to 7 and the app picking,
  for any servers and databases, live since 2026-11-24; the busy sign is off unless `BUSY_LAG_MS` is set. Not built: points 3 and 4.
- New reader audit: `docs/new-reader-audit.md`, what a fresh visit finds, what's fixed, how to test one.
  A reader's first key is made quietly (`makeKey`); one tip, once and even with tips off (`keep-books`,
  App.tsx, `always` in `features/guide/hints.ts`), offers Show key and Log in to a logged-out reader with books.
  No toast says what the reader can already see; toasts are for errors, Undo and what's hidden (a copied key).
- Readers' own manga sources (extensions, branch `feat/extensions`, plan `docs/extensions-plan.md`): a library adds
  only approved ones (`routes/extensions.ts`, at most 30) or asks for another. Home's worker copies the store daily,
  keeps every approved one installed ahead (~120 MB for all) and removes one off or refused at once (`keepInstalled`,
  `extensions/keeper.ts`; a run that changes nothing still ends an earlier failure, `recordWell`), so a tick works at once: a reader's own source missing from the kept source list fetches
  it again, once a minute at most (`sourcesFor`, `manga/suwayomi.ts`). It tries asked-for ones on a
  small test Suwayomi (`suwayomi-trial` in `infra/compose.yml`, 700 MB, no port; `SUWAYOMI_TRIAL_URL`, `trial.ts`: each
  step under 30 s, a search by a title's first 3 words), none while it doesn't answer (`answers`, `tryNext`); a new one fetches the store's list at its
  first install, and an old list's 404 fetches it again and tries once more (`install`, `listMayHelp`, `extensions/client.ts`). Home's Suwayomi is held to 2 GB, its Java heap 1 GB.
  Home's worker alone (never Azure) checks every approved and off one daily, one a minute, a reader's ask first:
  3 failed in a row turn one off for everyone, so the picker never offers it; one pass brings it back. The owner approves after the trial (`/admin/extensions`, `extensions/admin.ts`).
  The 423 that worked in the 2026-12-05 trial are approved as home copies the store (`extensions/worked.ts`,
  `copyStore`), unless refused or off since. The picker lists them A to Z (`byName`), those the library ticked first, set as it opens
  from the fresh list it waits for, so no row moves while it's open (`firstThenByName`, `orderOnce`); a series' page reads them first (`picksFor`).
  Azure's API puts Breader's Default Sources, then those a library added, on its own Suwayomi while awake (`keepWanted`);
  every Suwayomi reads the store at `index.pb` (keiyoushi took `repo.json` away on 2026-12-16); home's own are marked `core`:
  those put on by hand, and Breader's Default Sources listed in `extensions/defaults.ts`, which home's worker installs while
  approved (`keepDefaults`, never forcing one off or refused) and takes from readers' if installed for them.
  A search asks the core and the reader's own approved ones (`ext=` on `/manga/search`, `gateOf`, `extensions/sources.ts`);
  no source is hidden for 18+, only series marked 18+ while the reader's 18+ is off (`adultGenre`, `manga/suwayomi.ts`);
  any other not core that a reader asked for or that was installed for them is asked for no one else.
  The walk, prefetch and warm-up ask the core alone. Too many places: a reader's own are cut first (`find.ts`).
  The picker (`features/manga/SourcesPicker.tsx`, `sources.ts`): Sources in Browse's search box opens Breader's Default
  Sources on top in one group (MangaDex, `MANGADEX_SOURCE`, then the core), ticked until the library turns one off
  (`library_sources_off`, `/v1/extensions/remove` and `add` take them too), then every approved one with a tick,
  Add to's look; a store name typed whole lights Request, and the ask shows as Requested. The last one ticked
  never unticks: its box goes red with one line under
  its name (`isLastOn`, counting only the sources asked for the languages ticked; the server says `extension_last`,
  counting every one, a remove holding the library's row). Adding one as its own
  clears an old off for it. `off=` has no count cap, only `MOST_OFF_LENGTH`.
  Its language dropdown (`LanguagePick`, `sourceLangs.ts`, kept on this device in `breader.sourceLangs.v1`; before a pick
  English alone) lists the sources for the languages ticked and every-language ones (`all`); greyed and never asked,
  the reader's own for another language and the English defaults (`lookOf`); other languages' defaults are hidden.
  The defaults of a language not ticked go as `off=` (`langsOff`), the reader's own only for one ticked (`ownExtIn`). Request a Language at its foot (`language_asks`,
  `POST /v1/extensions/ask-language`) shows on the admin page's Sources part, Languages.
  Browse's search and a series' other copies send the ticked ones (`ext=`) and the defaults off (`off=`, `picksOf`); a
  search with nothing else left asks MangaDex all the same. The first search waits for the list, and while the
  window is open the search keeps the picks it had. The admin page's Sources part (`admin/Sources.tsx`, `sourcesView.ts`):
  To pick, Approved, Off, Refused or the whole store, each source's trial step by step, and Try, Approve or Refuse
  for those ticked.
- Load tests: `infra/load/` (run inside Docker's network): `readers.mjs` for the API,
  `voices.mjs` for the engine. How-to and numbers in `docs/load-tests.md`.

## Working here

- Tests run from the Docker test stack, not this checkout (see the owner's memory notes).
- Server tests: `npm test -w server` (needs the stack). App tests: `npm test -w frontend`.
- Every feature a reader can use goes in the guide (`frontend/src/features/guide/list.ts`): a line on
  what it does and where it is. A new one gets `since` (its day), so readers from before see it as New.
- Migrations only add (a table, a nullable column). Removals ship a release later.
- The server ships before the app, so an old tab may pull a new field and drop it. A new field on
  the pull: raise `FIELDS` (`frontend/src/data/sync.ts`), and every browser pulls its library once.
- Readers translate the app in their browser. Text in JSX sits alone in its element as one string
  (`<span>Save</span>` beside an icon, `` {`Pages: ${n}`} ``), slots beside other things take
  `Elements` (`lib/elements.ts`); `src/translatable.test.ts` checks it. `lib/translators.ts` keeps
  the app up if a translator moves a node anyway, and reports each place once. Book text is `translate="no"`.
- What's new notes (`frontend/src/features/news/notes.ts`): ask the owner for every single line
  before adding it; never decide alone. Shown once in a dialog, once only for an account, an address
  and a device (`server/src/routes/news.ts`). Notes up to `QUIET_THROUGH` show to no one.
  A note's `demo` adds See how, its video (`guide/Demo.tsx`); `shortcuts` has one but no start-page card.
- Never print `infra/.env` or any secret.
- Commits: one line, `type: message`. No em dashes. No Claude attribution.
- Keep this file, `infra/README.md` and the ADRs in step with every change.

@AGENTS.md
