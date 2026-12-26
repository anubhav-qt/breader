# Breader: to do later

## PDFs (`docs/pdf-reading.md`)
- [ ] A PDF with no words (a scan nobody ran through a reader) shows its pages only: reading its letters needs a model, not picked yet.
- [ ] After `READING` is raised, a PDF whose folder is gone from `ai/work` keeps marks that don't fit its new text (`reread.ts` tries again each hour): mark it anew, or keep the old text with the marks.
- [ ] Hindi printed by Chrome (and other programs that name its letters only in `ActualText`) shows its pages only: pdf.js 4.10 doesn't read those names.
- [ ] A Korean word cut at a line's end is joined by the words the book has elsewhere: right about 9 times in 10 where lines cut words (measured on one long text).

## Scalability plan (`docs/plan.md`, built and shipped 2026-12-07)
- [ ] Update the Cloudflare Cache Rule on `api.breader.site` with the catalog paths (`infra/README.md`).
- [ ] Run `modal deploy infra/modal/engine.py`, so Azure's Modal fallback switches from `/v1/run` to `/v1/submit`.

## Best copy and Coloured (1773ce0, live)
- [ ] Add the `places` paths to the Cloudflare Cache Rule on `api.breader.site` with the other catalog paths.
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
- [ ] `docker stats --no-stream breader-suwayomi-1 breader-suwayomi-trial-1` shows limits of 2GiB and 1GiB.
- [ ] The admin page's Sources part: approved ones say "Tried" a few minutes ago, one more each minute.
- [ ] `sh infra/update.sh` prints no "not following" line (run by hand, it prints here, not to `update.log`).
- [ ] `free -m`: the total and free memory, for the line on the engine below and Suwayomi's 2 GB.
- [ ] GCP's checkout (`~/breader`) still has the old `update.sh`, which never moves it: `git -C ~/breader pull --ff-only`
      there once, with WARP connected (`warp-cli --accept-tos connect`, then `disconnect`), so it follows too.

## The Azure standby (az1)
It takes `:latest` each time it wakes (seen 2026-11-28, 2026-12-16 and 2026-12-23). Its settings never follow.
- [ ] To change its settings: `az login`, then `sh infra/azure/deploy.sh sg southeastasia`.

## The AWS Suwayomi (down 2026-11-09 to 2026-11-18, nobody told)
- [ ] UptimeRobot: move the `api.` monitor to `/ready`, add `gcp.`'s `/health`, take out `fb.` (`infra/README.md`, Monitoring). What's there
  now: not checked.
- [ ] An UptimeRobot monitor on `sw.breader.site` (401 is up), so the next time it's down we hear.
- [ ] Find why the app couldn't open library manga on 2026-11-16, 21:45 to 21:51 IST (ThinkPad logs).

## Readers' next chapters in R2 (ADR 0003)
- [ ] Count every bucket in the account for the room (the keeper's token sees Breader's two only).
- [ ] The admin page's Infra part shows R2's bytes and writes; not its chapters, its room or whether it's capped (`manga-keep` detail `cloud`).

## Give a series of no known kind its kind (after the extensions work)
- [ ] Mangakakalot cuts strips into pages about 1500 px tall, so the tall-page rule never fires there; colour still helps.

## Sources for every language in Browse (found 2026-12-07)
- [ ] French, Turkish and Arabic have no defaults of their own yet (MangaFire covers French).
- [ ] Check on the ThinkPad, after its next store copy, that the other languages' defaults went on as core.

## Readers' feedback
- [ ] Its pictures are kept for good (R2, `feedback/`, counted in the free 10 GB): decide whether done ones go after a while. Two asks may share one, and one whose ask failed halfway has no row.

## Tests
- [ ] `server/test/cloud-s3.test.ts` fails on a new, empty test store: today's `rustfs/rustfs:latest` won't make a bucket for the region
      `auto` (`InvalidLocationConstraint`); `us-east-1` works. It passes on the dev stack because its buckets are there already. Look at
      every other `CreateBucketCommand` too (`server`, `e2e`, `infra`).

## Demo
- [ ] Check how all the demos look for new users.
- [ ] Add demos for every single thing in the guide.

## AI marker: who says what (from a reader's report on Devils, 2026-11-18)
- [ ] Devils (sha256 `e60217b3…`) was fixed by hand on 2026-11-18: 65 lines cut or given to who says them. A full re-mark would lose that. Its cast still has old duplicate ids.
- [ ] Other books marked before 2026-11-18 have the same kinds of mistakes: run the tag check over them (not checked yet).

## Attack on Titan (AniList 53390), found 2026-12-04
- [ ] A spin-off the model grouped with its original where no one site lists both stays joined: no rule
      tells them apart yet.

## Input mode setting
- [ ] Add a setting for **mouse-first** (default) or **keyboard-first**.
  - Mouse-first is what the current design assumes: left nav, hover reveals, clicks.
  - Shortcuts for everything are built, each one changeable (Settings, Keyboard shortcuts). Keyboard-first would add a command bar (e.g. `/` or `⌘K`) for chapters, fonts, themes and search, and visible shortcut hints.
  - Both modes must stay fully usable with either input. The setting only changes what the UI puts forward.

## Found while building the frontend
- [ ] Strip Project Gutenberg front matter and licence from EPUBs, so percentages match the story itself. It currently reads ~5% low on Alice.
- [ ] Poetry and verse in EPUBs lose their indentation, because publisher CSS is set aside.

## The lit sentence, found 2026-12-26
- [ ] Safari: in a chapter's first paragraph (Book layout) the big first letter never lights, and one letter too many lights at the sentence's end.
- [ ] Chrome: Find still cuts the lean off a match in italics.

## Comments (removed 2026-11-09)
- [ ] Next release: drop the `comments` and `commenters` tables (a migration), take them out of `FED_TABLES` and `server/src/db/schema.ts`. Nothing reads or writes them since the comments feature went.

## Phonon, the one voice (ADR 0005)
- [ ] Next release: remove what's left of uploaded voices (`server/src/routes/voices.ts`, `sync/apply.ts`'s voice checks; `/uploads` takes no voice any more), `ListedVoice`/`VoiceEngine` and `KOKORO_PACK_BYTES` in `shared`, and later the old voice columns.
- [ ] Phonon's speed on the ThinkPad (x86) and on a real phone, against the 8.5x measured on the Mac (`PER_POINT`, `features/audiobook/speed.ts`).

## Books in their own language (ADR 0006)
- [ ] Remote catalogue books count as English; tell their language too once the catalogue is live.
- [ ] Phonon 40m's speed and memory on the ThinkPad and on a real phone (425 MB a worker in `models.ts`, from the Mac).
- [ ] Some Polish and Swedish voices say a one-word line twice ("Tak.", "Tack."), and Dutch "enz." comes out garbled (`docs/voice-eval.md`).
- [ ] Listen to the 369 sample clips of the 14 languages beside English (`frontend/public/voices`): checked for length and loudness only.
- [ ] Newer French and German Phonon 40m models are out (2026-12-10); ours are the ones from November. Run the voice eval on them before changing.
- [ ] When the owner next opens the ThinkPad, they move its old Kokoro and Piper data to Phonon (not checked yet what is there).

## Audiobooks
- [ ] Delete `voices/books/` on the ThinkPad: audiobooks are made on devices now, and nothing reads it.
- [ ] Next release: remove the `/v1/audiobooks` stub (`server/src/routes/audiobooks.ts`) and its test, once apps from before it are gone.
- [ ] Chapters in the exported MP3 (ID3 CHAP frames), so players can jump between them. Issue #7.
- [ ] On a real phone: Maximum's three Phonon engines (heat, memory, a locked screen), and the speed check's guess against what it measures.
- [ ] After the engine's first release (96185ba, 2026-11-08), on the ThinkPad: `compose ps` shows engine healthy; `compose logs engine api` has no "terminate called" and no "engine down"; total and free memory (`free -m`); the budget, workers and threads at "engine listening". Seen from outside so far: engine up, 4 workers, budget 5553 MB, about 10.5 GB free.
- [ ] On production, still untried after that release: a panel job on the engine (the pages tried had their panels kept already). Live reading on the server worked (21 sentences, 0.6 to 1.7 s each).
- [ ] A smaller server image: Debian's `ffmpeg` brings a graphics stack (LLVM, Mesa, about 400 MB) Breader never uses. A static ffmpeg would take the image from 1.55 GB to about 1.2 GB. Issue #8.

## Engine load tests (at the end of the day's work, with the typechecks and tests)
- [ ] `infra/load/voices.mjs` on the ThinkPad itself (Phonon only now, ADR 0005): how many slow devices reading at once before a sentence waits, and its memory, to check the default budget (half the memory free) and 4 workers of 4.
- [ ] Live readers and panels together (`--live N --panels M`): is one worker kept for reading aloud enough, and how often is a reader told it's busy (24 waiting) and kept waiting?
- [ ] More workers for Phonon (it reads on one thread a worker, ADR 0005): try a worker a core against one for two cores on the ThinkPad, with its memory (about 400 MB a worker).

## Testing on real phones
- [ ] The device check (`features/reader/able.ts`) on real slow phones: is 1.5x for reading aloud, and a score of 0.5 for panels without a graphics chip, where they should be? Measured only on fast devices so far.
- [ ] Reproduce phone browsers properly, then tune voices and Immersive against them. So far both were tuned in code and a desktop browser only.
  - A real iPhone 13 with 1 to 2 GB free: Safari's memory ceiling for the voice worker, and what Cache Storage keeps when space is short.
  - Tapping a sentence to light it, the pace setter on the bottom line, and pages turning under the light.

## Manga, to decide after testing
- [ ] The reader: space above and below pages on phones, and a setting to offset spreads by a page.
- [ ] The shelf: files named like "c001" read as volume 1.
- [ ] MangaDex: picking a chapter's group by hand.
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
- [ ] Pool size for production: measure the ThinkPad's trip time to Supabase Mumbai first (Supabase free runs 15 queries at once).
