# Readers' own manga sources (extensions): plan

A reader asked for more sources than MangaFire. This was the plan; it's built and live (deea026,
9dcffe0, 1773ce0).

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
  browser, both off on our Suwayomis then (home's browser is on since 2026-12-22). The trial searches a title's first 3 words (`searchWords`).

## The idea

- A few sources stay everyone's, as now (the core): the picker shows them with MangaDex as Breader's Default
  Sources, ticked; a library may turn any off (`library_sources_off`), but keeps at least one source on that isn't 18+.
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
- An 18+ extension shows only with 18+ on, like its series (to change: decision 5).
- Home's worker alone checks every approved and off source once a day on the test Suwayomi (`tryNext`,
  `extensions/keeper.ts`), a reader's ask first. 3 failed checks in a row turn one off for everyone and out
  of the picker; one check passed brings it back. Azure checks nothing.
- A memory cap for Suwayomi in compose, so a bad extension can't starve the API or the engine:
  2 GB, its Java heap 1 GB (`JAVA_TOOL_OPTIONS`, as the image's README says). All 423 approved installed and
  no cap peaked at 1.0 GB on the Mac (2026-12-06). The ThinkPad has 22 GB (owner); its use there isn't measured yet.
- The test Suwayomi is `suwayomi-trial` in compose: its own volume, no published port, 1 GB (700 MB
  until 2026-12-22, what ran the 672 trials of 2026-12-05) and a 384 MB heap. While it doesn't answer, no source is tried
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
3. Decided 2026-12-05: Azure too. Its Suwayomi starts each wake with three, so its API puts in
   Breader's Default Sources, then every approved source a library added, every minute while awake
   (`keepWanted`), and removes none. The defaults were added 2026-12-16: home away, Azure had only
   the three its start script puts in.
   Home marks its own extensions `core`; any other approved or installed one is asked only for its readers.
4. Decided 2026-12-06: Suwayomi 2 GB with a 1 GB heap, the test one 700 MB with 384 MB (1 GB
   since 2026-12-22, for the browser). An extension that
   keeps failing is taken off for all (3 daily checks in a row).
5. Decided 2026-12-10: no source is ever hidden whole for 18+. Every approved source can be ticked and
   searched by every reader; only series marked 18+ hide while the reader's 18+ switch is off, for the
   defaults and a reader's own alike (`adultGenre`, `manga/suwayomi.ts`). Built 2026-12-10: `readersOwn`
   (`extensions/sources.ts`) asks 18+ sources whatever the switch, the picker lists them always, and the
   last one ticked counts them too.
6. Decided 2026-12-10: Breader's Default Sources for every reader are MangaDex, MangaFire, Weeb Central,
   Asura Scans, Mangago, MangaHere, Atsumaru, MangaTown and MangaHub (all passed the trial). Breader
   joins their copies of a series and picks the best, as it does today. Mangakakalot, MangaRaw Club,
   Manga Ball, MangaRead.org and MangaKatana stay tick only. Built 2026-12-10: the defaults are a list in
   code (`extensions/defaults.ts`); home's worker installs each approved one and marks it core
   (`keepDefaults`, `keeper.ts`), and takes one installed for readers as the core. One off or refused is
   never forced on; a failed install is tried again the next minute. Each other language is asked one at a time.
7. Decided 2026-12-10: other languages' defaults, all passed the trial. Spanish: InManga. Japanese: RawSakura.
   Brazilian Portuguese: Mango Toons. Indonesian: Komik Station, Softkomik. Korean: 11toon. Chinese: DM5,
   Copy Manga. Russian: InkStory, MangaPoisk. Vietnamese: NetTruyen, CuuTruyen. Thai: Tanuki-Manga, Sodsaime.
   French, Turkish and Arabic get none for now (MangaFire covers French). In `defaults.ts` since 2026-12-10:
   home's next store copy approves them (`copyStore`), and its worker installs them as the core.
8. Since 2026-12-23 (owner) Browse has the same dropdown in place of its own language list, and both are one pick:
   see `docs/areas/manga-sources.md`, The picker.
   Decided 2026-12-10: the Sources window filters by language with a dropdown in the library's style
   ("English" and a caret), one or more languages ticked (mock A).
   The languages picked decide which sources a search asks, and what the window lists; MangaDex and MangaFire
   are always asked. Every language's defaults stay ticked as Breader's default. Owner, 2026-12-11: a source for
   a language not picked is never asked but is shown greyed (its tick dimmed, still ticks and unticks) when it's
   the reader's own (or was as the window opened) or an English default; other languages' defaults are hidden
   (`lookOf`, `shownOf`, `ownExtIn` in `sources.ts`). Before a pick, English alone is ticked (never the browser's
   language). Unticking a language is always allowed. The last one ticked counts only the sources a search asks
   for the languages picked (`countedOn`); the server, which can't know the pick, counts every one. The pick is kept on this device only. The dropdown lists the
   languages that have sources, with Request a Language at its foot (`components/Request.tsx`), its asks on
   the admin page's Sources part. English ticked asks all 9 English defaults; unticked, only MangaDex and
   MangaFire of them (owner, 2026-12-10). Built 2026-12-10: `LanguagePick` in `SourcesPicker.tsx`, the rules
   in `sourceLangs.ts` (`breader.sourceLangs.v1`); a search sends a language's defaults not picked as `off=`
   (`langsOff`, `picksOf`), so the server needs nothing new. A source for every language (store code `all`)
   is always listed and asked. Asks: `POST /v1/extensions/ask-language` into `language_asks`, one a name per
   library in any case (`languageAskKey`); the admin page lists them under Languages, Done clears them.

## Order of the rest (owner, 2026-12-05)

1. Done 2026-12-05 (server): search asks each reader's own sources only (`extensions/sources.ts`, `ext=`). The app sends them with the picker.
2. Done 2026-12-05: the B picker in Browse (`features/manga/SourcesPicker.tsx`, `sources.ts`).
   2026-12-10: Breader's Default Sources on top in one group, each one able to be turned off (`off=`).
3. The admin page redesigned whole, the sources view in it: the owner says what they want first.
4. Done 2026-12-06 (9dcffe0): Suwayomi's memory cap, the test Suwayomi on (`suwayomi-trial`), the walk's
   archive from 50 GB to 100 GB (`mangaArchiveMb`), and the ThinkPad's updater bringing in `compose.yml`
   changes by itself (`follow`, `infra/update.sh`), so the visit after this ship is the last.
5. A full test, then ship.

MangaBaka sync is separate: it has OAuth and a library API (mangabaka.org/developers); its write
calls and rate limits are not checked yet. It would sit beside AniList and MAL in `trackers/`.
