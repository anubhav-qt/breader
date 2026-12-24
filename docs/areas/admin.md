# The admin page

The owner's page, and readers' feedback. Main folders: `frontend/src/admin/`, `server/src/routes/admin.ts`,
`frontend/src/features/feedback/`.

The marker's health: [ai-marker.md](ai-marker.md). The Sources part: [manga-sources.md](manga-sources.md). Trackers
asked for: [trackers.md](trackers.md).

## The page

- The admin page (`frontend/src/admin/`, `Admin.tsx`; `/admin.html?demo` on a pretend server): Breader's black only,
  one top bar picking a part (Marker, Health, Accounts, Feedback, Infra, Sources; `?part=`), the part alone in one big
  rounded panel.
- Each part's name has a tiny raised mark (`marks.ts`): Marker the books worked on and waiting, Feedback the open
  ones, Sources those to pick plus trackers asked (99+ at most); a red dot on Health, Accounts or Infra when
  something's wrong.
- Feedback and sources lists are asked every minute and after each change here (`lists.ts`).
- A part's top stays put and only its list scrolls (`.adm-fill`, `.adm-scroll` in `admin.css`; Health and Accounts
  only side by side).

## Infra

- The admin page's Infra part (`frontend/src/admin/Infra.tsx`, `infraView.ts`) maps every server, copy and store.
- Each API server says how it is every 30 s (GCP 2 min, `SEEN_EVERY_S`) in `server_seen` (`server/src/lib/seen.ts`);
  any server reads it back with `feed_copies` and the pool's tables (`server/src/lib/infra.ts`), so Azure is never
  woken to ask.
- The AWS watcher sends its misses in `x-breader-watch` on each ask, believed only with `WATCH_KEY` where set.

## Health

- The admin Health tab's Self-Destruct button does nothing (`SelfDestructButton.tsx`).

## Feedback

- Readers ask for a feature or report a bug in one dialog, Request Feature / Report Bug, in words, pictures or both
  (`frontend/src/features/feedback/`, `server/src/routes/feedback.ts`); they show on the admin page
  (`frontend/src/admin/`). What's being written is kept in memory until it's sent (`draft.ts`).
- The camera button takes the page as it's seen into a bug (`shutter.ts`, `screenshot.ts`), one screenshot at a time,
  with Where filled in (`where.ts`). It's in the reader's top line on every screen, and in the library's header and a
  series' page; on small screens the library's is a row in Settings, and a series' page has none.
- The camera's picture is the page drawing itself, so no prompt shows (`screenshot.ts`): a copy with its styles, fonts
  and on-screen pictures written in becomes an SVG on a canvas, at most `PICTURE_SIDE`. A picture its site won't share
  is an empty box. `e2e/tests/screenshot.spec.ts` holds it to the browser's own.
- Every picture sent is made small and written afresh on the device (`pictures.ts`): WebP, or JPEG on Safari.
- Working and Done (with the admin's one line) tell the library that sent it, or the browser with no library by its
  sender id (`feedback.sender`, `features/feedback/sender.ts`), once each: a thin toast, and the What's new dialog
  (`features/feedback/replies.ts`).
- An ask may carry quick picks and pictures (`feedback.picks`, `feedback.pictures`), 20 MB in all (`FEEDBACK_BYTES`,
  every other ask 1 MB). Each picture is made again as WebP, at most 2000 px, with nothing the camera wrote beside it,
  one at a time on a server (`lib/feedbackPictures.ts`), and kept in the private bucket under `feedback/` by its hash,
  before the row is written.
- A server takes in two asks over 1 MB at once and answers the next 503 before reading it (`fewBigAtOnce`, `lib/http.ts`),
  so a small one never fills its memory; no picture may open to more than `PICTURE_SIDE` squared pixels.
- Only the admin page gets a picture back (`GET /admin/feedback/:id/pictures/:n`). While the file store is away, words
  alone still go in, and an ask with pictures gets a 503, so the app asks its next server.
