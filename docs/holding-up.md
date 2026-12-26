# How it holds up

What keeps readers' books safe and the app going when something breaks, and where it is in the code.

## This device's library

`frontend/src/lib/store.ts`: a read that fails throws, so a library that couldn't be read is never taken for an empty one and saved over.
Lists that other tabs change go in with `save` (all of it or none, and it throws), files with `set` (kept in memory and said so when the
device is full). The library shows only once it's read; saves wait and are tried again. The last places are also left in localStorage as
the page closes (`data/lastPlaces.ts`), as the browser may give no time to save.

## Which library a device holds

Every push, pull and upload names the library the browser holds (`libraryId`, `library=`). A session on another one is refused
(`other_library`, `checkHeld`), and the app opens its own again (`openOwn`, `data/sync.ts`). Moving to another library takes along the books
only this browser has (`carryLocked`), all saved at once. An upload that stops moving for 45 s is given up (`lib/putFile.ts`) and waits
2 minutes, doubling to 6 hours, while the others go on. Log out names what it would delete (`logOutQuestion.ts`, `unsaved`).

## A login that takes over a library

A key library claimed by an account is merged by the sync's own rules (`server/src/lib/moveLibrary.ts`): the later place, the further mark, all
the time read, edits filled in, the same file or series as one book. Every column that names a library is decided in `LIBRARY_COLUMNS`, and a
test fails on a new one. A series its owner shares with no one is refused (`owner_keeps_it`). A key library in Public, or opened by its
readers, never expires.

## A comic kept in one place

A comic nobody opens leaves R2 only after the ThinkPad's copy was read whole and matched what the reader uploaded
(`server/src/jobs/comics.ts`), with its row locked, and goes straight back if anything fails halfway. The daily check fails when the
ThinkPad's copy of one is gone (`jobs/repair.ts`).

## Text cut whole

Text is cut only between whole characters (`frontend/src/lib/cutText.ts`), as half an emoji can't be kept by Postgres, and the server cleans
every JSON body (`server/src/lib/cleanText.ts`, `readJson`). A copy that loads afresh sends its readers to the primary first
(`sendReadersAway`, `server/src/mirror/feed.ts`).

## Backups

Two dumps a night: the copy's, and one straight from Supabase of the tables the copy never has. `server/src/db/kept.ts` says how every table
comes back, and a test fails on a new one. To restore: `dist/restore.js`, and Supabase is lost in `infra/README.md`.

## What a page may reach

`frontend/scripts/siteHeaders.ts` writes the build's `_headers`: a Content-Security-Policy from the build's own servers and buckets, and no
framing. A new outside host goes there. `vite preview` sends them too. A book's HTML asks other sites for its pictures and nothing else, and keeps none of its own
classes (`books/sanitize.ts`). The API's answers carry their own (`server/src/app.ts`).

## Files made to break us

Every EPUB and CBZ is unpacked by `frontend/src/books/archive.ts`, counted as it unpacks and refused past `LIMITS`. The marker extracts each
book in a process of its own (`ai/tools/cli/open.ts`, 4 GB of heap) with a note on disk (`opening.json`): one that was open twice when the
marker ended, or failed twice, is set aside until the admin's Try now. A file the app's parsers import from outside `books/` must be in
`server/Dockerfile`'s COPY and `.dockerignore`.

## Addresses from outside

A series Suwayomi hasn't met is taken in only if its address stays on its source's own site (`server/src/manga/address.ts`). The AI reads web
pages through `ai/tools/publicweb.ts` alone: public addresses, checked as it connects. Supabase's certificate is checked once
`server/certs/supabase-ca.crt` is there (`server/src/db/tls.ts`).

## Services apart

Each Suwayomi is on a network of its own behind a relay, so an extension reaches none of ours. Each service gets only the settings it reads
(`infra/compose.test.mjs`). `infra/ship.sh rollback <commit> [--dry]` goes back to a commit that was shipped, and `live` fails on a standby over 14 days
behind. The dev stack answers this machine alone (`DEV_BIND`). Tests: `infra/{networks,ship,update}.test.sh`.

## What runs on the servers

With a key set, `ship.sh` signs each image by its digest (cosign, `IMAGE_SIGN_KEY`) and `update.sh` runs no other (`IMAGE_PUBLIC_KEY`): the image's
name here is always put back to the one that may run, so nothing starts one that was refused. Azure's Suwayomi fetches its scripts at a commit,
never a branch (`infra/azure/suwayomi.sh`). yt-dlp is taken only once it has been out for 3 days (`server/src/jobs/ytdlp.ts`, the Dockerfile).
To turn signing on: `infra/README.md`, Signed images.

## Who a limit counts

`callerOf` (`server/src/lib/network.ts`): an IPv4 address, or an IPv6 one's /64, as a home moves about in it. `makeCount` (`lib/http.ts`) keeps
the counts in Redis, so all copies of the API share them, logins too (`auth.ts`); in the process when Redis is away. The AWS watcher's count is
believed only with `WATCH_KEY`, once a server has one. `/v1/uploads` takes books and covers alone.

## A silent database

Every pool has a limit (`REQUEST_MS`, 15 s; `patient()` for jobs, `server/src/db/client.ts`), and file stores one on silence
(`lib/storeLimits.ts`). A lost database is a 503 `database_away`, and the app moves on to the next server. `/ready` says how Supabase, the copy
and Redis are. A copy left behind is still read while Supabase is away (`db/reads.ts`).

## Manga read right

Suwayomi itself being away is never blamed on a copy (`EngineAway`, `server/src/manga/down.ts`). An entry of several chapters
("Ch.1-7 (Batch)") is read as such (`manga/ranges.ts`, `holds` on `MangaChapter`): at its first chapter, or as an extra when its chapters are there
too. Descriptions go through `manga/plain.ts`, names through `decoded` (`shared/src/entities.ts`). A search says when a source didn't answer
(`short`) and gives up to 3 near names when it finds nothing (`closest`).

## When a piece of the app breaks

Whatever breaks inside a `Piece` or `Boundary` (`frontend/src/components/Boundary.tsx`) closes alone, never the page. Pieces loaded late use
`lazyPiece` (`lib/lazyPiece.tsx`), asked for again the next time. The app itself broken shows `AppStopped`. A book opened by its address is tried
again by itself while nobody answers (`lib/keepTrying.ts`); a broken one goes back to the library with one toast. `useLibrary` gives one object
until the library changes.

## Offline

The worker (`frontend/public/sw.js`) keeps the app a whole build at a time. The build lists its files (`scripts/appFiles.ts`,
`/assets/files-*.json`), the page says when it's idle (`keepApp`, `lib/keepLoaded.ts`), and a new page takes over only once its files are here. The kept
page opens at once, the network's fetched behind it, so a new build shows one open later. While a new build's files aren't all here the network's page
opens, and gives way to the kept one after 3 s, so no one is left on an old build. The old build's pieces stay until the new one has opened. With
Save-Data on or little room, only what's used is kept.

## Books in any language and script

A text file is read in whatever it was saved in (`frontend/src/books/decode.ts`); a locked or blank file is refused with its reason
(`books/refused.ts`). Each chapter has its direction (`books/direction.ts`), and the book's text its `lang` (`textLang`, `voice/lang.ts`). A book that reads right
to left only scrolls (`onlyScrolling`, no Layout in Aa). Play waits 20 s for a language at most (5 s with the server away), then asks, and the
reader's answer beats the server's. The `ai-langs` job always writes one: `und` when it can't tell, asked again after 30 minutes when the models
were away, and after a day when the file couldn't be read.

## Writes done once

A write that isn't the same done twice (feedback and its replies, What's new, `/shared/create`, `copy`, `answer`) goes with a random id (`?once=`,
`ONCE`, `frontend/src/lib/api.ts`), the same on each try. The server does it once, whichever server gets it (`once`, `server/src/lib/once.ts`; `done_once`,
sealed, 3 days). A device's manga panels count only from a library 3 days old, and agree only with one on another network of the same kind
(`panels/kept.ts`; `lib/network.ts` keeps a keyed mark, never the address).

## Checks before a ship

`infra/ship.sh` runs every check on the machine it ships from; GitHub runs none. `npm test` covers the marker (`ai/` has its own `npm ci`), the voice eval's graders and infra too. The server tests' Redis is the
stack's, on port 56379; under `CI` a missing one fails instead of being left out. `SHIP_RELEASES=on` makes a GitHub
release of each ship (`step_release`).

## Pages turned

A touch that lands while a page's turn still moves hits the document, not the page, so the reader takes those too (`swipes`, `Reader.tsx`). With less
motion on, nothing has any transition time at all (`global.css`): a page is measured as it changes, and even 1 ms gave the old width.

## Journeys in a browser

`e2e/` walks the built app and the real API as a reader would (`npm run test:browser`, about 3 minutes; it needs the stack's Postgres and file store, and the voice files): add
and read a book, open it again, a key on a second device, an account, offline, a manga chapter, the reader's boxes on a phone, and axe on 8 pages
(`access-known.json` is what's known to fail). `E2E_REUSE=1` uses a stack left running.
