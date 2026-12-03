# New reader audit (2026-12-03)

Friends trying Breader for the first time, not logged in, kept hitting bugs. This file lists what a
fresh visit finds, and how to test one.

## Done (not committed)

- Tips are off for a device with no guide settings yet (`features/guide/seen.ts`, `first()`), test in
  `seen.test.ts`.
- A network may make 50 libraries an hour, not 10 (`server/src/routes/libraries.ts`), test in
  `server/test/libraries.test.ts`.
- The empty Books and Manga pages show the cards and the guide link first, then Start with a book
  (or manga) and its two buttons (`features/guide/Welcome.tsx`, `guide.css`).
- The empty Shared page no longer ends "Share one you have from its ⋯.": the ⋯ read like cut-off text.
- 5: two tabs no longer make two keys. `makeKey` (`data/useLibrary.ts`) keeps a key another tab saved
  and shows it only in the tab that made it; `ensureKey`, `addFiles` and `AddBook` all use it. Test in
  `data/makeKey.test.ts`.
- 7: a book link this browser lacks goes back to the library with "That book isn't in this browser."
  (App.tsx), once the library, its first sync (`tried`, `data/sync.ts`) and the shared library are in.
  A link to a book it has still opens, after a reload too.
- 9: while the key isn't saved on the server, Settings' Library key says why (its sync line), and a
  login names the real cause (`notSavedWhy`, `data/sync.ts`), such as too many tries from this network.
  (The first key's own dialog, which said "Not saved yet", went with 4.)
- 1, 12, 13: the library menu asks for its own Public switch and asks only with a library on the
  server (`hasLibrary`, `LibraryMenu.tsx`), so a keyless reader sees no Public switch and sends no
  401s; the key footer shows only with a key (`hasKey`). Renaming Shared with no key works (a setting).
- 8: opening one's own library by key, or logging in to it, takes it off Shared's list (`forgetOwn`,
  `data/shelf.ts`, `openWithKey` returns the library's id). Test in `data/forgetOwn.test.ts`.
- 10: an empty file (0 bytes, or a TXT or MD of only blanks up to 64 KB) is turned away with
  "“name” is empty" in Add, a drop and Bulk add (`books/empty.ts`). Test in `books/empty.test.ts`.
- 11: each browser keeps a feedback sender id (`features/feedback/sender.ts`), sent with feedback and
  with the ask for replies, so a keyless sender gets Working and Done too (`feedback.sender`, migration
  0045, `routes/feedback.ts`). Tests in `sender.test.ts` and `server/test/feedback.test.ts`.
- 4 and 6: no key dialog pops up any more; the first key is made quietly (`makeKey`, `ensureKey`,
  `AddBook.tsx`; `FreshKey.tsx` is gone). Instead one tip, once, even with tips off (`always`,
  `features/guide/hints.ts`): "You can only open this with your library key right now. / Log in to link
  it to your account." with Show key (the Library key dialog) and Log in. It shows to a reader known to
  be logged out with books of their own, never in a book: after the first one read, or at once if one
  is added unread. On phones its buttons take a row of their own (`is-many`). Test in `hints.test.ts`.
  The Library key dialog's buttons wrap on phones (`key-actions`): they ran off the edge.
- 14: a oneshot is never grouped with the series it shares a name with (`isOneshot`, `shared/src/manga.ts`;
  `find.ts`). Test in `server/test/sources.test.ts`.
- No toast says what the reader can already see: logged in, a book added, saved to or taken off Shared,
  Add to's Done line (`doneLine` is gone), made public, asked or answered, the shared tab's star, a
  library taken off the list, books taken out, a key opened, feedback sent. Errors, Undo, a new
  library's copied key, "That's your own key" and the feedback replies' thin toast stay. In a book, the
  keys that move the place say nothing (seconds, sentence, chapter); volume, mute, speed and text size
  still say their new value (`Reader.tsx`).
- A double click on Add book added the book twice (found live, 2026-12-03). It runs once now and the
  buttons wait while it goes in (`oneAtATime`, `lib/oneAtATime.ts`, in `AddBook.tsx`).

## Found (tested in the browser)

Numbers stay as first found; 1 and 4 to 14 are done above, 2 is not a bug.

2. Not a bug: Reset is only in the dev server's PreviewBar (`devTools`, `import.meta.env.DEV`), never
   shown to readers. Log out (`logOutAll`), the readers' way, does call `DELETE /v1/session`.
3. Any empty shared library (made with New shared library, or opened by key) shows a fully blank
   Shared page: no name, no empty state, nothing to do. A new one's key shows only in a passing toast.

## Worked fine

- Browse and a series' page with no key, Add to, Public's Save (a copy, kept after a reload).
- Making an audiobook, Read aloud.
- Open someone's library with a bad, empty, odd or lowercase key.
- Sign up (8 characters at least), log out, a wrong password's message, an email with odd case or a space.
- Books in this browser, Move to account. Get Breader Pro with 0 cans and no key. Feedback, Guide, 18+.
- Dropping bad files (clear messages), Paste text edge cases, phones (LibraryPick).
- Adding a book while the server is away: no error shows, and the key is saved once it's back.

## Seen once, not reproduced

- Double-clicking Read on a Public book once left the reader on "Opening…" with the key dialog over it.
  Probably 7, now done; that dialog is gone too.

## Not tested yet

- Storage blocked (private mode), a first visit with an old key in the link.

## How to test a fresh visit

- The dev server (`npm run dev`) puts sample books in every new library (`useLibrary.ts`, `import.meta.env.DEV`),
  so test the built app: `npm run build -w frontend`, then preview `breader-built` (port 4173).
- Local API: `docker start breader-dev-primary-1 breader-dev-redis-1 breader-dev-s3-1 breader-dev-mirror-1`, then the
  API with 4173 allowed. Never start `breader-dev-worker-1` (no marking on the Mac). An override file with
  `services.api.environment.ALLOWED_ORIGINS` and the same for `migrate` (the 5173 list plus `http://localhost:4173`), then
  `docker compose -p breader-dev -f infra/compose.dev.yml -f <override> up -d --no-deps --no-build api` and
  `... run --rm --no-deps migrate` (sets the file store's CORS).
- A fresh visitor in the page: `POST http://localhost:8787/v1/auth/sign-out` with
  `content-type: application/json` and body `{}` (without it the server says 415 and the old library
  comes back), and `DELETE http://localhost:8787/v1/session`, both with credentials, then clear localStorage,
  sessionStorage and every IndexedDB database, then reload.
- Each new library counts against the network's hourly limit; `docker restart breader-dev-api-1` clears it.
- App tests need Node 24 (`~/.nvm/versions/node/v24.21.0/bin`): Node 18 has no global `crypto`.
