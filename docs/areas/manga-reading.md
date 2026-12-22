# Manga reading

What is saved ahead, which copy of a series is read, a copy that's down, pages in colour, in R2 and offline. Main
folders: `server/src/manga/`, `frontend/src/books/`, `frontend/src/features/manga/`.

Series marks: [sync-and-data.md](sync-and-data.md). Panels: [voices-and-panels.md](voices-and-panels.md). A cover that
won't load: [servers.md](servers.md).

## The walk

- The manga walk (`server/src/manga/walk.ts`, ThinkPad only, `MANGA_WALK`): whenever readers are quiet, it saves more
  series deeper in Browse's lists, never starting over (its place in `MANGA_ARCHIVE_DIR/walk`; the archive up to 100
  GB there, `mangaArchiveMb`).
- The walk's day: 1,500 Popular, 1,500 Top rated, 1,000 Updated, 1,000 Trending, then 18+ the same. Each as its sheet
  asks (`sheet`, `prefetch.ts`), AniList's page too; no pictures until read.
- After the 04:00 prefetch the update pass (`manga-update`) fetches again what the sites updated.
- A Memo answer gone from the store but in the archive is given at once and fetched again behind (`lib/cache.ts`).
- Every series the walk saved that a site has goes on its shelf (`manga/shelf.ts`, `walk/shelf.jsonl`).

## The best copy

- The walk keeps each series' places with their copies measured (`manga:v1:places`, 60 days, by every place's id), the
  series walked before first (`fill`, `walk.ts`).
- A series' page reads these places at once (`/manga/series/:id/places`, `/manga/source/:id/places`, only places the
  reader's sources would ask, `placesOf`) and shows the best copy before the search ends (`useCopies`' `kept`); a
  series read from there before every copy was measured moves to the best one from its next chapter (`onBetter`,
  `setRemoteUrl`).

## A copy that's down

- A copy whose site won't send its first picture is down for everyone (`manga:v1:down`, `server/src/manga/down.ts`,
  `GET /manga/down`): its pages fail at once (`manga_down`), and home's copy 0 tries one page an hour till it comes.
- A dead page whose list was asked within a minute fails at once, never asked twice (`LISTED_FRESH_MS`,
  `suwayomi.ts`).
- The app reads the next best copy instead of one that's down (`readFrom`, `books/down.ts`), from the first failed
  page on this device: the reader swaps in place, no loader (`SWAP_COPY`, App.tsx), once, with one thin toast naming
  both (`useCopyDown`).
- A page that fails shows its loader and is asked again by itself (2 s, doubling to 30 s); readers never get Try
  again.
- What Browse, Sources, Public, Download, Revisit and Check couldn't get is asked for again the same way as a page
  that fails (`lib/keepTrying.ts`), its reason shown with a ring; what can't come says why, once.

## Coloured

- Coloured (`features/manga/coloured.ts`): a series with a copy of an edition in colour (`sharpestColour`) gets a
  switch on its page, in its ⋯ and four swatches beside Aa in the reader (coloured while on, `SWATCHES`), kept on this
  device per colour copy (`breader.coloured.v1`; each series' colour copy noted by its places' ids,
  `breader.colourCopies.v1`).
- Each grey page fades to the colour copy's page that looks the same, in its chapter of the same number
  (`reader/colour/`: `match.ts` small grey looks matched in order, `tint.ts`, `pictures.ts` drawn to the grey page's
  shape, so panels stay put); a page it hasn't got, or one in colour already (a cover, `colourShare`), stays as it is.

## Pages in R2

- Each library's 2 comics read most lately go in the public R2 bucket `breader-pages`, the chapter read to and 25
  after it, put by the ThinkPad's keeper (`server/src/manga/cloud.ts`, ADR 0003, `docs/adr/0003-pages-in-r2.md`).
- The app reads pages in R2 first (`frontend/src/lib/cloud.ts`), and a MangaFire series' list too while home is away.
- Free only: under 9 GB, 900,000 writes a month.

## Downloads

- A series' page downloads chapters to read offline (`books/kept.ts`): each row's button (download, ring while it
  comes, tick to remove, retry), or Download chapters to pick many, Shift-click for a run (`features/manga/keep.ts`,
  `KeepButton.tsx`).
