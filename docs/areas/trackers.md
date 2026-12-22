# Trackers

AniList, MyAnimeList and MangaBaka: importing a reader's list, and keeping it in step. Main folders:
`server/src/trackers/`, `frontend/src/features/lists/`.

In progress.

## Import

- AniList and MyAnimeList import (branch `feat/trackers`; picks and mocks in the owner's memory, trackers): a reader's
  public list read by user name, no login (`GET /manga/lists/:tracker/:user`, `readerList` in `manga/anilist.ts` and
  `manga/mal.ts`, MAL with `MAL_CLIENT_ID`; an AniList 403 means a private list there only, elsewhere AniList away,
  `refused`, never kept); a MAL series' AniList card, 50 ids at a time (`GET /manga/anilist/mal`).
- A series' list status is a reader's edit (`edit.status`, `library_items.edit_status`).
- The app's import (`frontend/src/features/lists/`): + Add's Import from Connected Trackers or the empty Manga
  shelf's Import list; series come
  in 3 at a time with Rise in (`bringIn.ts`), sure when MangaDex links the tracker page, else dashed; dated by the
  list (`at`), opened at the chapter after the last read (`place.ts`, `opensAtMark` in `books/mark.ts`).
- A series an import found and a Check ride the sync's outbox with their books (`tracker.put`, `tracker.checked`,
  `sync/apply.ts`); the unsure list follows the server but keeps what's still waiting there (`reconcile`,
  `importState.ts`), and one import runs at a time on a device (a lock in localStorage, beat every 5 s). The list is
  read only once the library is ready, so a starting tab never wipes it (App.tsx).

## MangaBaka

- MangaBaka has no list by user name: Import list's MangaBaka reads the list of the account linked to the library
  (`GET /v1/trackers/mangabaka/list?page=N`, MangaBaka's v2 list a page of 100 at a time with the `next` page,
  `listPage` in `trackers/sites.ts`; an older app without `page` gets the whole list till its request ends,
  `wholeList`).
- The app brings MangaBaka's list in lot by lot as pages come (`listInPages`, `lists/pages.ts`), however long.
- Each series carded by its AniList id, else its MAL id (`trackers/bakaList.ts`, AniList `byIds`), sure only by its
  AniList card, and keeps its MangaBaka id.
- MangaBaka not linked, the dialog's Link starts MangaBaka's login there and comes back to it (`startLogin`'s `from`,
  `backTo`, `trackers.ts`).
- A series' MangaBaka id is found by its AniList or MAL id, again each week while none (`bakaToFind`, `run.ts`); a
  save keeps it unless the AniList or MAL id changed (`saveSeries`, `trackers/series.ts`).
- MangaBaka's refresh token works once: a renewal holds the link's row (`renewHeld`, `links.ts`) and takes another's
  fresh renewal if there is one.

## Connect Trackers

- Connect Trackers (Settings, `ConnectSync.tsx`): AniList, MAL and MangaBaka, each site's own OAuth login in the same
  tab, back at `/anilist`, `/mal` or `/mangabaka` (`anilist.html`, `mal.html`, `mangabaka.html`, `loginBack.ts`), the
  server swaps the code (`routes/trackers.ts`) and keeps the tokens sealed in `tracker_links` (`trackers/links.ts`),
  per library. Disconnect forgets them, and ends a MangaBaka login on MangaBaka too (`revoke`, `trackers/sites.ts`).
- A login the site takes back is marked broken until the reader connects again; its chain button drops it.
- A 403 on one series (`SeriesRefused`) is kept as sent, like a missing one; only the profile and list break a login.
- The app keys reach production sealed in the image (`server/trackers-keys.enc`, `trackers/sealedKeys.ts`,
  `npm run seal-trackers -w server`).
- A tracker not offered is asked for by name under the sites (`components/Request.tsx`, `POST /v1/trackers/ask`,
  `tracker_asks`, `trackers/asks.ts`) and shows as Requested; the admin page's Sources part lists them under Trackers
  (libraries, first and last asked), Done clears those ticked, and Sources' mark counts them (`trackerAsks`).

## Sync

- Switches Sync, Auto Sync, Sync all, Sync 18+ are synced settings (Sync on turns Auto Sync on, `withSwitch`): Auto
  Sync sends a series as it's read further (off: Sync now), Sync all adds a series not on the list (off: only those on
  it).
- A series is kept off the lists by its own Sync to connected trackers, in its ⋯ and on its page (`edit.track` false,
  `edit_track`).
- `trackers/run.ts` (every minute, the ThinkPad or `TRACKER_SYNC`) writes each series' chapters and status (`plan.ts`,
  never lowers a list) by its ids in `tracker_series` (from the import, else `ids.ts`).
- Sync now looks at every series once, over as many runs as a site's pace takes (each series' `sent` says the ask it
  was looked at for, `asked`).
- A series a site fails for rests, 2 minutes doubling to an hour, so the others get their turn, and holds up Sync now
  3 tries at most (`Rests`, `rests.ts`); a site only too busy (`SiteBusy`) rests nothing.
- With nothing sent yet (a new login), the list's own entry stands in (`heardOn`).
- A paused, dropped or planned series is set to reading once a chapter more is read (`readOnStatus`,
  `lists/place.ts`).
- Mark as finished sets `completed` on the lists (`finishedStatus`); a mark in an extra with no number says the
  chapters read before it (`ReadMark.chapters`).

## Check

- A series found by name alone is unsure (dashed) and never syncs until Check (`CheckList.tsx`, `PickSeries.tsx`,
  `POST /v1/trackers/checked`).
- The "N to check" toast closes once nothing is left to check, in any tab (`nothingToCheck`, `importState.ts`).
- Check is also in a dashed series' ⋯ (Check the match); Not it merges into a series already in My manga (`furtherOf`); Discard has
  Undo.

## Left

- Not built yet: the series page's Import.
