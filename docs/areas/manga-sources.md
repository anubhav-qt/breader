# Manga sources

Readers' own manga sources (extensions): the store, the trial, the daily check, the picker, and which sources a search
asks. Main folders: `server/src/extensions/`, `frontend/src/features/manga/`, `frontend/src/admin/`.

## State (in progress)

- Readers' own manga sources (extensions, branch `feat/extensions`, plan `docs/extensions-plan.md`): a library adds
  only approved ones (`routes/extensions.ts`, at most 30) or asks for another.

## The store and what's installed

- Home's worker copies the store daily, keeps every approved source installed ahead (~120 MB for all) and removes one
  off or refused at once (`keepInstalled`, `extensions/keeper.ts`; a run that changes nothing still ends an earlier
  failure, `recordWell`), so a tick works at once: a reader's own source missing from the kept source list fetches it
  again, once a minute at most (`sourcesFor`, `manga/suwayomi.ts`).
- The 422 sources left of those that worked in the 2026-12-05 trial are approved as home copies the store (`extensions/worked.ts`,
  `copyStore`), unless refused or off since.
- A source taken away from everyone goes in `GONE_SOURCES` (`shared/src/extensions.ts`, by package and by source id):
  home's worker refuses it and takes it off (`dropGone`, `keeper.ts`), what's kept from before names it no more
  (`keptRight`, `manga/index.ts`; `manga/shelf.ts`), and a series read from it goes on from its next copy with
  nothing said (`books/down.ts`). Atsumaru since 2026-12-22: its site blocks home's internet address.
- Azure's API puts Breader's Default Sources, then those a library added, on its own Suwayomi while awake
  (`keepWanted`); every Suwayomi reads the store at `index.pb` (keiyoushi took `repo.json` away on 2026-12-16); home's
  own are marked `core`: those put on by hand, and Breader's Default Sources listed in `extensions/defaults.ts`, which
  home's worker installs while approved (`keepDefaults`, never forcing one off or refused) and takes from readers' if
  installed for them.

## The trial and the daily check

- Home's worker tries asked-for sources on a small test Suwayomi (`suwayomi-trial` in `infra/compose.yml`, 1 GB, no
  port; `SUWAYOMI_TRIAL_URL`, `trial.ts`: each step under 30 s, a search by a title's first 3 words), none while it
  doesn't answer (`answers`, `tryNext`); a new one fetches the store's list at its first install, and an old list's
  404 fetches it again and tries once more (`install`, `listMayHelp`, `extensions/client.ts`).
- Home's Suwayomi is held to 2 GB, its Java heap 1 GB.
- Both have their WebView on (`KCEF_ENABLED`, a Chromium in the image): MangaFire's extension has needed it for every
  call since 2026-12-17. Azure's has it off, so MangaFire doesn't read there.
- A site may give its chapters other addresses (MangaFire did all of its then). The old ones still read: as a series'
  chapters are fetched again, each old address is kept with its new one (`movedIn`, `manga/suwayomi.ts`,
  `manga:v1:sw-moved`, a year from the last time the list was made), by its number, or number, name and scanlator where
  a number has several. Lists give a moved chapter by the first id it had (`byFirstIds`), so downloads, kept pages,
  panels and votes stay its own; it reads by any of its ids. Lost, it's found again by the list kept. One gone is
  `manga_not_found`, never down. The hourly check of a copy down also tries another chapter listed now (`stillDown`, `down.ts`).
- Home's worker alone (never Azure) checks every approved and off source daily, one a minute, a reader's ask first: 3
  failed in a row turn one off for everyone, so the picker never offers it; one pass brings it back.
- The owner approves a source after the trial (`/admin/extensions`, `extensions/admin.ts`).

## Which sources a search asks

- A search asks the core and the reader's own approved ones (`ext=` on `/manga/search`, `gateOf`,
  `extensions/sources.ts`); no source is hidden for 18+, only series marked 18+ while the reader's 18+ is off
  (`adultGenre`, `manga/suwayomi.ts`); any other not core that a reader asked for or that was installed for them is
  asked for no one else.
- The walk, prefetch and warm-up ask the core alone.
- Too many places: a reader's own are cut first (`find.ts`).
- Browse's search and a series' other copies send the ticked ones (`ext=`) and the defaults off (`off=`, `picksOf`); a
  search with nothing else left asks MangaDex all the same.
- The first search waits for the list, and while the picker's window is open the search keeps the picks it had.
- The defaults of a language not ticked go as `off=` (`langsOff`), the reader's own only for one ticked (`ownExtIn`).
- `off=` has no count cap, only `MOST_OFF_LENGTH`.

## The picker

- The picker (`features/manga/SourcesPicker.tsx`, `sources.ts`): Sources in Browse's search box opens Breader's
  Default Sources on top in one group (MangaDex, `MANGADEX_SOURCE`, then the core), ticked until the library turns one
  off (`library_sources_off`, `/v1/extensions/remove` and `add` take them too), then every approved one with a tick,
  Add to's look; a store name typed whole lights Request, and the ask shows as Requested.
- The picker lists the approved sources A to Z (`byName`), those the library ticked first, set as it opens from the
  fresh list it waits for, so no row moves while it's open (`firstThenByName`, `orderOnce`); a series' page reads them
  first (`picksFor`).
- The last one ticked never unticks: its box goes red with one line under its name (`isLastOn`, counting only the
  sources asked for the languages ticked; the server says `extension_last`, counting every one, a remove holding the
  library's row).
- Adding a source as its own clears an old off for it.
- The languages manga is read in are one pick (`lib/mangaLangs.ts`, kept on this device in `breader.sourceLangs.v1`;
  before a pick English alone; Browse's own from before 2026-12-23 becomes it, `moveBrowsePick`), ticked in the same
  dropdown (`LanguagePick`) in Browse and in the picker. The first ticked is the one liked best.
  A language ticked as the menu opens keeps its row till it closes, though nothing offers it; Tab past the menu closes it.
- They go to the server as `lang=en,ko` (`MangaLangs`, `langsIn`, shared): a search asks the sources of any of them
  (`places`, `suwayomi.ts`), MangaDex and an AniList card give the first it's read in (`readableCard`, `aniFound`), and
  every card says which (`readIn`). Codes are MangaDex's (`mangaLang`: zh-Hans is zh). None ticked: any language, from the
  every-language sources alone (owner, 2026-12-10).
- A series' page keeps to one language, the one its copy is read in (`pageLang.ts`): copies in another never mix in.
- Browse's lists follow a tick after a short pause (`LANG_PAUSE_MS`), and once the picker's window closes. Browse lists
  MangaDex's languages and the sources' (`browseLangs`), the picker those with sources; both, any other ticked.
- The picker lists the sources for the languages ticked and every-language ones (`all`); greyed and never asked, the
  reader's own for another language and the English defaults (`lookOf`); other languages' defaults are hidden.
- Request a Language at the language dropdown's foot (`language_asks`, `POST /v1/extensions/ask-language`) shows on
  the admin page's Sources part, Languages.

## The admin page's Sources part

- The admin page's Sources part (`admin/Sources.tsx`, `sourcesView.ts`): To pick, Approved, Off, Refused or the whole
  store, each source's trial step by step, and Try, Approve or Refuse for those ticked.

The rest of the admin page: [admin.md](admin.md).
