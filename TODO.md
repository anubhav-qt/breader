# Breader: to do later

## Immersive on PDFs, properly (soon, asked by the owner 2026-12-18)
A PDF's page is drawn as a picture, so nothing can dim or light up; its reader hides Immersive for now (`setCanLight`, `voice/prefs.ts`).
- [ ] Know where each sentence and word sits on the drawn page (pdf.js's text positions, through the trim in `pdfCrop.ts`).
- [ ] Dim the page and light the words over it, in every theme, in Pages and Scroll, with a voice and at the reader's own pace.
- [ ] Begin from a tapped sentence, numbered paragraphs, and a stop at pictures, as other books have. A scan with no words stays without it.
- [ ] Then show it again: the play bar's Immersive, the voice sheet's Mode, and their labels (`canImmerse`, `canLight`).

## Scalability plan (`docs/plan.md`, prepared 2026-12-07)
- [x] Opt 1: Collapse `POST /v1/sync/push` hot path (`read.put`, `time.put`, simple `edit.put`) plus session check into `sync_push_batch` PLpgSQL function (1 Mumbai trip) with TS fallback for other types and parity tests (ADR 0007). (Load test `infra/load/inside.sh` not run yet; `breader-manga` test stack not running.)
- [x] Opt 2 (step 1 of 2): Add shared manga catalog JSON routes to `shared/src/public.ts` (`isCookieFreePath` omits browser cookies on GET while `PUBLIC_CATALOG_OPEN = false` keeps exact-origin CORS and `private` caching for already-open tabs), add `trackRough` 15s rough TTL, narrow `isMedia` in `server/src/lib/media.ts`, add tests, and update Cloudflare Cache Rule docs in `infra/README.md`.
- [x] Opt 2 (step 2 of 2): Catalog JSON is always `public` with wildcard CORS (no switch; the Self-Destruct button does nothing now).
- [ ] Opt 2 after ship: update the Cloudflare Cache Rule on `api.breader.site` with the catalog paths (`infra/README.md`).
- [x] Opt 3: Move shared `pace.ts`, `http.ts` rate limits, `panels/seats.ts`, and `readerAsked()` to Redis (with in-memory fallback), move `Scheduler` into `server/src/engine/serve.ts` (keeping a `/v1/run` fallback in `engine/index.ts` for older engines like Modal before redeploy), switch `disk.ts` and `archive.ts` to direct-disk reads with copy-0 periodic trim, gate background chores to copy 0 (plus `shelf.jsonl` tailing), add `server/src/cluster.ts` (`API_COPIES=4`), and set ThinkPad CPU caps/shares in `infra/compose.yml` and `pom/infra/compose.yml` (ADR 0008).
- [ ] Opt 3 post-ship: Run `modal deploy infra/modal/engine.py` after shipping the new server image so Azure's Modal fallback switches from `/v1/run` to `/v1/submit`.
- [x] Opt 4: Add `version` and change-log triggers to `sync_meta`, add `sync_meta` to `FED_TABLES`, gate `makeReads` (`server/src/db/reads.ts`) on `mirror_state.fed === FED` so copies never serve an old random timeline before reload finishes, serve `GET /v1/sync/pull` from `c.var.read.db` with safe primary fallback when missing or `since > rev`, and test multi-device lag, stale `fed`, and real restore cases.
- [x] Opt 5: Replace the linear scan in `NameIndex` (`server/src/manga/names.ts`) with a Unicode-safe compressed Radix Trie (exact-prefix fast path `<= 3` chars, pruned Damerau-Levenshtein walk `>= 4` chars, clean re-indexing), plus 10k+ differential parity tests and 20k+ benchmark.

## Best copy and Coloured (built 2026-12-10, not shipped)
- [ ] Ship the server first (the `places` routes), then the app: an old server answers them 404 and the page waits for the search, as before.
- [ ] After ship: add the `places` paths to the Cloudflare Cache Rule on `api.breader.site` with the other catalog paths.
- [ ] Coloured matches a page by how it looks in grey, small: a colour copy whose pages differ in more than colour (new art, other cuts) shows its grey page.

## The one ThinkPad visit, after the extensions ship (prepared 2026-12-06)
From then on its updater moves its checkout with each release (`follow`, `infra/update.sh`).
In the checkout the updater runs (`systemctl --user cat breader-update.service | grep ExecStart` shows where):
- [ ] `git status -sb` says `## dev...origin/dev` and lists no files. On another branch: `git switch dev`.
      Files listed: look at them (`git diff`) before going on, since nothing moves a checkout with edits.
- [ ] `git pull --ff-only` brings the new `compose.yml` and `update.sh`.
- [ ] `grep -c '^MANGA_ARCHIVE_MB=' infra/.env` says 0, so the new 100 GB applies
      (1: delete that line). No `.env` line is new.
- [ ] `docker compose -f infra/compose.yml up -d` starts `suwayomi-trial`, and restarts Suwayomi with its cap
      and the worker with the trial's address.
How to see it worked:
- [ ] `docker compose -f infra/compose.yml ps` shows `suwayomi` and `suwayomi-trial` Up.
- [ ] `docker stats --no-stream breader-suwayomi-1 breader-suwayomi-trial-1` shows limits of 2GiB and 700MiB.
- [ ] The admin page's Sources part: approved ones say "Tried" a few minutes ago, one more each minute.
- [ ] `sh infra/update.sh` prints no "not following" line (run by hand, it prints here, not to `update.log`).
- [ ] `free -m`: the total and free memory, for the line on the engine below and Suwayomi's 2 GB.
- [ ] GCP's checkout (`~/breader`) still has the old `update.sh`, which never moves it: `git -C ~/breader pull --ff-only`
      there once, with WARP connected (`warp-cli --accept-tos connect`, then `disconnect`), so it follows too.

## The Azure standby (az1) is behind prod (since 2026-11-26)
- [ ] `az login` fails with AADSTS530035 (Microsoft security defaults): finish the sign-in, then run
      `sh infra/azure/deploy.sh sg southeastasia` and check `az1.breader.site/health` says prod's release.
      It is still on an image from before 427dc88 (public feed), so while home is away readers get the older server.

## The AWS Suwayomi (down 2026-11-09 to 2026-11-18, nobody told)
- [x] Capped at 1.3 GB, and its machine rebooted by a CloudWatch alarm (`infra/README.md`).
- [ ] An UptimeRobot monitor on `sw.breader.site` (401 is up), so the next time it's down we hear.
- [ ] Find why the app couldn't open library manga on 2026-11-16, 21:45 to 21:51 IST (ThinkPad logs).

## Readers' next chapters in R2 (ADR 0003)
- [ ] Paribelle's backups go to MEGA, never Breader's Cloudflare (it is Breader's only). The old
      paribelle-backups bucket is being emptied (2026-11-28); delete the bucket once it's empty.
- [ ] Then count every bucket in the account for the room (the keeper's token sees Breader's two only).
- [ ] The admin page shows what R2 holds (`manga-keep` detail `cloud`: chapters, bytes, room, writes, capped).

## Give a series of no known kind its kind (after the extensions work)
- [x] A search gives one the kind of a known copy in the lot, the walk's shelf or AniList's lists (`kinded`).
- [x] The rest: a guess of our own, no key (`manga/guess.ts`, `manga/looks.ts`): manga or strip, as manhwa and manhua
      read the same. Held-out sites at 0.95: 50 to 73% guessed, 98.8 to 99.6% right; with pages, 89% of 90 guessed, all right.
- [x] The owner picked `GUESS_BAR` 0.95 (2026-12-05). On thin info (no people, a tag or two) 0.95 was 98 to 100% right.
- [ ] Mangakakalot cuts strips into pages about 1500 px tall, so the tall-page rule never fires there; colour still helps.

## Sources for every language in Browse (found 2026-12-07)
- [x] Defaults for Spanish, Japanese, Portuguese, Indonesian, Korean, Chinese, Russian, Vietnamese and Thai,
      picked from the 2026-12-10 trial (`extensions/defaults.ts`); the Sources window picks languages.
- [ ] French, Turkish and Arabic have no defaults of their own yet (MangaFire covers French).
- [ ] Check on the ThinkPad, after its next store copy, that the other languages' defaults went on as core.

## Demo
- [ ] Check how all the demos look for new users.
- [ ] Add demos for every single thing in the guide.

## Feedback replies (admin page)
- [x] **Working** and **Done** (with a one-liner) on each feedback, told once to the library that sent it.
- [ ] Feedback sent before a library is registered (no library) can't be told anything.

## AI marker: who says what (from a reader's report on Devils, 2026-11-18)
- [x] Someone else's words quoted inside a line read in that person's voice (`ai/procedure.md` 5.2, `nest` in `ai/tools/marks.ts`).
- [x] Lines whose speech tag names someone else are read again before packing (`ai/tools/tags.ts`, `settle` in `ai/tools/mark.ts`).
- [x] A new cast id with the same name as someone in the cast becomes theirs (`mergeCast`, `ai/tools/kimi.ts`).
- [ ] Devils (sha256 `e60217b3…`) was fixed by hand on 2026-11-18: 65 lines cut or given to who says them. A full re-mark would lose that. Its cast still has old duplicate ids.
- [ ] Other books marked before 2026-11-18 have the same kinds of mistakes: run the tag check over them (not checked yet).

## Attack on Titan (AniList 53390), found 2026-12-04
- [x] Check said "Not found": a "no site has it" was kept 3 days. Now trusted 6 hours, then looked for
      again; a Suwayomi with no sites listed yet makes a search short, not none. Which blip made it: not checked.
- [x] Find more hid it: one site's "X - subtitle" joined its "X" (by the shared author, and by the model's
      group). Now kept apart (`listedApart`), and old groups split as a lot shows both (`joinedWrongly`).
- [ ] A spin-off the model grouped with its original where no one site lists both stays joined: no rule
      tells them apart yet.

## Input mode setting
- [ ] Add a setting for **mouse-first** (default) or **keyboard-first**.
  - Mouse-first is what the current design assumes: left nav, hover reveals, clicks.
  - Keyboard-first adds shortcuts for everything, a command bar (e.g. `/` or `⌘K`) for chapters, fonts, themes and search, and visible shortcut hints.
  - Both modes must stay fully usable with either input. The setting only changes what the UI puts forward.

## Parked from the design spec
- [ ] Define the Immersive reading style (a third style next to Book and Modern).
- [ ] Choose hosting and a backend for private books (library key) and the Shared Library.
- [ ] Decide what Remove means for a book someone else put on the Shared Library (hide it just for me?). For now only the person who shared a book can remove it, so their popover shows Favourite alone.
- [ ] Design layouts for phone-width browsers (v1 design covers desktop web only).

## Found while building the frontend
- [ ] Strip Project Gutenberg front matter and licence from EPUBs, so percentages match the story itself. It currently reads ~5% low on Alice.
- [ ] Poetry and verse in EPUBs lose their indentation, because publisher CSS is set aside.

## Comments (removed 2026-11-09)
- [ ] Next release: drop the `comments` and `commenters` tables (a migration), take them out of `FED_TABLES` and `server/src/db/schema.ts`. Nothing reads or writes them since the comments feature went.

## Phonon, the one voice (ADR 0005)
- [ ] Next release: remove what's left of uploaded voices (`server/src/routes/voices.ts`, `sync/apply.ts`'s voice checks; `/uploads` takes no voice any more), `ListedVoice`/`VoiceEngine` and `KOKORO_PACK_BYTES` in `shared`, and later the old voice columns.
- [ ] Phonon's speed on the ThinkPad (x86) and on a real phone, against the 8.5x measured on the Mac (`PER_POINT`, `features/audiobook/speed.ts`).
- [ ] Hindi and Japanese: Phonon has no model; those books read only in the browser's own voice (ADR 0006).

## Books in their own language (ADR 0006)
- [ ] Remote catalogue books count as English; tell their language too once the catalogue is live.
- [ ] Phonon 40m's speed and memory on the ThinkPad and on a real phone (425 MB a worker in `models.ts`, from the Mac).
- [ ] Listen to the 195 new sample clips (`frontend/public/voices`): checked for length and loudness only.
- [ ] When the owner next opens the ThinkPad, they move its old Kokoro and Piper data to Phonon (not checked yet what is there).

## Audiobooks
- [ ] Delete `voices/books/` on the ThinkPad: audiobooks are made on devices now, and nothing reads it.
- [ ] Next release: remove the `/v1/audiobooks` stub (`server/src/routes/audiobooks.ts`) and its test, once apps from before it are gone.
- [ ] PDFs: read their pages' words into an audiobook as well.
- [ ] Chapters in the exported MP3 (ID3 CHAP frames), so players can jump between them. Issue #7.
- [ ] Initials split a sentence: "by O. Henry" is said as "by O." and "Henry", with a pause between (`sentencesIn`, reading aloud too). Issue #3.
- [ ] On a real phone: Maximum's three Phonon engines (heat, memory, a locked screen), and the speed check's guess against what it measures.
- [x] One shared engine on the ThinkPad that hands out its CPU and memory to all its work: reading aloud live and the panel model (ADR 0002, `server/src/engine/`).
- [x] Audiobooks made on devices only, never on the ThinkPad.
- [ ] After the engine's first release (96185ba, 2026-11-08), on the ThinkPad: `compose ps` shows engine healthy; `compose logs engine api` has no "terminate called" and no "engine down"; total and free memory (`free -m`); the budget, workers and threads at "engine listening". Seen from outside so far: engine up, 4 workers, budget 5553 MB, about 10.5 GB free.
- [ ] On production, still untried after that release: a panel job on the engine (the pages tried had their panels kept already). Live reading on the server worked (21 sentences, 0.6 to 1.7 s each).
- [ ] A smaller server image: Debian's `ffmpeg` brings a graphics stack (LLVM, Mesa, about 400 MB) Breader never uses. A static ffmpeg would take the image from 1.55 GB to about 1.2 GB. Issue #8.

## Engine load tests (at the end of the day's work, with the typechecks and tests)
- [ ] `infra/load/voices.mjs` on the ThinkPad itself (Phonon only now, ADR 0005): how many slow devices reading at once before a sentence waits, and its memory, to check the default budget (half the memory free) and 4 workers of 4.
- [ ] Live readers and panels together (`--live N --panels M`): is one worker kept for reading aloud enough, and how often is a reader told it's busy (24 waiting) and kept waiting?
- [ ] More workers for Phonon (it reads on one thread a worker, ADR 0005): try a worker a core against one for two cores on the ThinkPad, with its memory (about 400 MB a worker).

## Testing on real phones
- [ ] The device check (`features/reader/able.ts`) on real slow phones: is 1.5x for reading aloud, and a score of 0.5 for panels without a graphics chip, where they should be? Measured only on fast devices so far.
- [x] The server voice is open to every signed-in reader with a confirmed address, on a slow device (it was `SPEECH_EMAILS` only).
- [ ] Reproduce phone browsers properly, then tune voices and Immersive against them. So far both were tuned in code and a desktop browser only.
  - A real iPhone 13 with 1 to 2 GB free: Safari's memory ceiling for the voice worker, and what Cache Storage keeps when space is short.
  - Tapping a sentence to light it, the pace setter on the bottom line, and pages turning under the light.

## Manga, to decide after testing
- [ ] The reader: the scrolled column's width on desktop (860px), space above and below pages on phones, a setting to offset spreads by a page, and reading direction per series rather than for all.
- [ ] The shelf: a series card shows its number, not its cover; files named like "c001" read as volume 1.
- [ ] MangaDex: picking a chapter's group by hand; covers on another device need the laptop on.
- [ ] Your own servers: how many chapters a Suwayomi series opens at a time (now the one before and seven after); its UI login (only no login or a basic one now); reading an OPDS book page by page (its page streaming) before or instead of downloading it; the catalog on the Books shelf too.
- [ ] Limits: a key library's 100 MB a file, and the header wrapping on the narrowest phones (320px).

## Manga on an HDD
- [ ] Add a hard disk to the ThinkPad for manga no one is reading, so the SSD (150 GB of pages, `MANGA_CACHE_MB`) never has to let a page go.
  - A whole series moves to the HDD once no one has opened any of its pages for 30 days. Its file times are when a reader last used them (server `manga/disk.ts`); the keeper's reads are quiet and don't count.
  - Asked for again, it's read from the HDD, copied back to the SSD (the whole series, in the background), and served from there.
  - Pages are kept by a hash of `page:<chapter>:…`, so the move needs a series → pages index first (or keys that start with the series).
  - The server already warns in Sentry when the SSD cache is nearly full or has to drop pages: that's the cue to do this.

## More room in the database (ADR 0001)
- [ ] When Supabase's free 500 MB or 5 GB a month gets near, split the shared manga and AI data
  (panels, series matches, AI notes) into a second free Supabase. Measure the biggest tables first.
- [ ] Later, if one database per kind still isn't enough: split by reader (each library's data in
  one database, a map of which). Never split a library's tables apart: a sync push and a key claim
  each write several tables in one transaction.

## Speed, measured on a slow phone (4x CPU)
- [ ] A long manhwa strip (12000 px tall) takes the panel finder about 1.9 s in its worker. Scrolling stays smooth, but its panels come late.
- [ ] Browse takes about 1 s to first show on a slow phone. Since 2026-11-07 it asks where a page of series is read in one call, not 30; not measured on a phone yet.
- [x] The 150-reader failure was Docker's port forwarding on the Mac, not the pool (docs/load-tests.md).
- [ ] Pool size for production: measure the ThinkPad's trip time to Supabase Mumbai first (Supabase free runs 15 queries at once).
- [x] CORS rebuilt every page and cover answer to add `Vary: Origin`: public pages and covers now skip cors() (ADR 0001, point 1).
- [ ] The names drop-down's `distance` is about 10% of the API's CPU at 1,200 readers.
- [ ] A place save makes about 12 trips to the database, 10 inside one transaction: fewer trips.
