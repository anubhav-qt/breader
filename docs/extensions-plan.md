# Readers' own manga sources (extensions): plan

A reader asked for more sources than MangaFire. This is the plan; nothing is built yet.

## What we know (checked 2026-12-05)

- Every source is a Mihon extension inside Breader's Suwayomi. Installed there, it is everyone's:
  Suwayomi has no per-user extensions. Ours put in MangaFire, Weeb Central and Asura Scans
  (`infra/aws/extensions.sh`, the ThinkPad's worker the same).
- An extension is Java code running inside Suwayomi's own process, with no fence around it.
  Suwayomi had no memory or CPU cap in `infra/compose.yml` (2 GB and a 1 GB heap since 2026-12-06).
- Measured on the dev stack: bare Suwayomi ~870 MB. The 3 extensions are 120 to 235 KB each and
  added almost no memory. CPU peaked at 40% of one core for seconds while installing, 23% loading
  pages. Weeb Central took 17 to 24 s a step, waiting on its site. One series each; no heavy
  extension tried (those that need a hidden browser for Cloudflare).
- keiyoushi's store (the only one we use) lists 1,724 extensions: 483 English, 189 "all",
  1,097 marked 18+. It says nothing about weight or trust beyond being in the store.
- Every English and "all" one tried with the trial on 2026-12-05 (`docs/sources-checked-2026-12-05.tsv`):
  423 of 672 read through to pictures, 309 of the 483 English. 72 need a Cloudflare bypass or a hidden
  browser, both off on our Suwayomis. The trial searches a title's first 3 words (`searchWords`).

## The idea

- A few sources stay everyone's, as now (the core).
- A reader adds more from an approved list, for their library only. Others never see or ask them.
- Anything not on the list, the reader asks for; the ask shows on the admin page.
- Home keeps every approved one installed ahead, so a tick works at once; one off or refused goes.
  Measured 2026-12-05 on dev: all 420 more in about 5 minutes, Suwayomi 899 MB to 1,019 MB idle.
  Azure, asleep most days, puts in only those a library added, each wake.

## How it would work

- `library_sources` (library, extension, added): which extra sources a library has. Synced like other settings.
- `extension_ok` (extension, verdict, why, measured): the approved list and each one's trial.
- Search, Browse and a series' sheet (its other copies, a search by names) ask the core plus the reader's
  own. Cached answers are per source, then joined per reader, so one reader's sources never leak into
  another's results. `copyMemo` is a series' scanlator groups, not other sites; AniList's cards
  (`aniFound`) and the walk's saved lists ask the core alone.
- The walk, the prefetch and the R2 keeper stay on core sources only.
- An 18+ extension shows only with 18+ on, like its series.
- Home's worker alone checks every approved and off source once a day on the test Suwayomi (`tryNext`,
  `extensions/keeper.ts`), a reader's ask first. 3 failed checks in a row turn one off for everyone and out
  of the picker; one check passed brings it back. Azure checks nothing.
- A memory cap for Suwayomi in compose, so a bad extension can't starve the API or the engine:
  2 GB, its Java heap 1 GB (`JAVA_TOOL_OPTIONS`, as the image's README says). All 423 approved installed and
  no cap peaked at 1.0 GB on the Mac (2026-12-06). The ThinkPad has 22 GB (owner); its use there isn't measured yet.
- The test Suwayomi is `suwayomi-trial` in compose: its own volume, no published port, 700 MB and a
  384 MB heap (what ran the 672 trials of 2026-12-05). While it doesn't answer, no source is tried
  (`answers`, `tryNext`), so none fails for it. New or wiped, it fetches the store's list at its first
  install (`install`, `client.ts`): without that, every trial failed at install.

## Decisions for the owner, one at a time

1. Decided 2026-12-05: both. A trial on the test Suwayomi first, then the owner's pick on the admin
   page (`GET` and `POST /admin/extensions`, `extensions/admin.ts`). The pick stands even over a failed trial.
   Every one that worked on 2026-12-05 (423) is approved from the start (`extensions/worked.ts`); new asks wait for the owner.
2. Decided 2026-12-05: mockup B. A Sources button in Browse's search bar (icon and count) opens a
   window (a sheet from the bottom on phones): every approved source with a tick, and at its foot a
   field "Request a Source" with a Request button, lit once the name typed is a site in the store.
   A requested one shows in the list as Requested. Mockups: https://claude.ai/artifact/GYBqt7uubTStBPExTJe7gJ
3. Decided 2026-12-05: Azure too. Its Suwayomi starts each wake with the core alone, so its API puts in
   every approved source a library added, every minute while awake (`keepWanted`), and removes none.
   Home marks its own extensions `core`; any other approved or installed one is asked only for its readers.
4. Decided 2026-12-06: Suwayomi 2 GB with a 1 GB heap, the test one 700 MB with 384 MB. An extension that
   keeps failing is taken off for all (3 daily checks in a row).

## Order of the rest (owner, 2026-12-05)

1. Done 2026-12-05 (server): search asks each reader's own sources only (`extensions/sources.ts`, `ext=`). The app sends them with the picker.
2. Done 2026-12-05: the B picker in Browse (`features/manga/SourcesPicker.tsx`, `sources.ts`).
3. The admin page redesigned whole, the sources view in it: the owner says what they want first.
4. Done 2026-12-06, not shipped: Suwayomi's memory cap, the test Suwayomi on (`suwayomi-trial`), the walk's
   archive from 50 GB to 100 GB (`mangaArchiveMb`), and the ThinkPad's updater bringing in `compose.yml`
   changes by itself (`follow`, `infra/update.sh`), so the visit after this ship is the last.
5. A full test, then ship.

MangaBaka sync is separate: it has OAuth and a library API (mangabaka.org/developers); its write
calls and rate limits are not checked yet. It would sit beside AniList and MAL in `trackers/`.
