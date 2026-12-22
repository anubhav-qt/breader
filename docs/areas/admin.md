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

- Readers send requests and feedback from the app (`frontend/src/features/feedback/`,
  `server/src/routes/feedback.ts`); they show on the admin page (`frontend/src/admin/`).
- Working and Done (with the admin's one line) tell the library that sent it, or the browser with no library by its
  sender id (`feedback.sender`, `features/feedback/sender.ts`), once each: a thin toast, and the What's new dialog
  (`features/feedback/replies.ts`).
