# Manga search

Finding a series: Browse's search, a series' kind, which copies are one series, and the catalogue's routes. Main
folders: `frontend/src/features/manga/`, `server/src/manga/`.

Which sites a search asks: [manga-sources.md](manga-sources.md). What the walk saves for it:
[manga-reading.md](manga-reading.md). The golden set for one series' copies: [testing.md](testing.md).

## Browse's search

- Browse's search (`features/manga/Browse.tsx`, `findMore.ts`): the 3 closest the walk saved (`GET /manga/saved`,
  fuzzy, `manga/names.ts`: "yunna" finds Yuuna), a whole name alone at first, then 3 the sites find live, then Find
  more (3 and 3 more; a card on PC, a button on phones).
- The names under Browse's search box come only from the walk's shelf (`/manga/saved/names`).
- A site's saved series was read in English (`SHELF_LANG`), so another language gets only the AniList ones
  (`readable`).
- Originals come first; a doujinshi or anthology shows only for its whole name typed over 90% right (`SIDE_CLOSE`,
  `namedWhole`, its "(Doujinshi)" or "dj" left out), saved or live (`wantedSide`, `find.ts`; MangaDex asks for them
  apart, first lot only).
- A oneshot is never one of a series' copies (`isOneshot`).
- A batch entry ("Ch.1-7") counts as all its chapters (`manga/ranges.ts`); a search says `short` (a source didn't
  answer) and `closest` (near names).

## A series' kind

- Comics and series of no known kind are unknown (`knownKind`, `KNOWN_KINDS`, shared): never in Browse's lists, but
  any search by name shows them (`wantedKind`, `find.ts`; `names.ts`), with no Panels mode and no "Comic" label.
- A search by name asks every kind, then gives an unknown site series the kind its series is known by (`kinded`,
  `manga/index.ts`): another copy in the lot (`withCopiesKind`, shared), the walk's shelf (`kinds`, `shelf.ts`: a copy
  it saved, or a whole saved name of one kind), then AniList's lists seen (`kindNamed`); then drops kinds not asked.
- A series still of no kind (never a comic) gets a guess, manga or strip (`guess` on its card, `manga/guess.ts`): what
  its site says (title, people, tags, description; weights in `manga/kinds.json` from `ai/kinds/train.py`), and on the
  ThinkPad its first chapter's middle pages, looked at behind the search one series at a time and kept 180 days
  (`manga/looks.ts`). Under `GUESS_BAR` sure it stays unknown.
- A guess never puts a series in Browse's lists or filters it out; Manga shows "Manga" and reads with Panels, a strip
  shows no kind and reads scrolled (`shownKind`, `readsAs`, shared).
- A series' page knows its kind as a search would (`known`, `sourceSeries`).

## One series or two

- One site's "X" and "X - subtitle" are two works, whatever else joins them (`listedApart`, shared): the model is told
  so and its groups checked (`withoutApart`), and a kept group joining them splits when a lot shows both
  (`joinedWrongly`, `manga/same.ts`).
- An AniList series found on no site is trusted so 6 hours (`ANI_NONE_FOR`, `manga/index.ts`), then looked for again;
  a Suwayomi listing no sites yet (starting) makes a search short.

## The models behind it

- Manga's small model jobs (joining a search's copies `manga/same.ts`, checking Browse's tabs `manga/curate.ts`) ask
  NVIDIA alone (`makeTidiers`: the two share 2 calls at once), and only for a reader: the walk, the prefetch and the
  warm-up ask no model (`withoutModels`, `lib/unasked.ts`) and go by what's kept.
- A cached answer made with no model, or with the model too slow (`modelMissed`), is redone behind the next reader to
  ask for it, from the store or the archive (`@unasked`, Memo in `lib/cache.ts`); a page of AniList's list, 3 at a
  time (`regroupBehind`, `manga/index.ts`).

The books' small jobs, and how each model is asked: [ai-marker.md](ai-marker.md).

## The catalogue's routes and names

- Shared read-only manga catalog JSON routes (`/v1/manga/anilist*`, `/v1/manga/saved*`, `/v1/manga/series/*`,
  `/v1/manga/source/*`) are listed in `shared/src/public.ts`: browsers ask with no cookie (`isCookieFreePath`) and the
  API always answers with wildcard CORS + `public, max-age=...` (`isPublicPath`; `max-age=15` when `Memo` returned an
  `@unasked` or stale answer via `trackRough` in `lib/cache.ts`; `lib/media.ts` checks explicit media paths).
- `NameIndex` (`manga/names.ts`) uses a Unicode-safe compressed Radix Trie with inline integer entry refs (exact
  prefix fast path `<= 3` chars, pruned Damerau-Levenshtein walk `>= 4` chars).
