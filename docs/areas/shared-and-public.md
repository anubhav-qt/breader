# Shared and Public

Libraries others can open, the public feed, copies and asks, and Add to. Main folders:
`frontend/src/features/shared/`, `frontend/src/features/add/`, `server/src/routes/shelf.ts`.

18+ on these shelves, and a sharer's covers: [library.md](library.md).

## The public feed

- Public feed: a library made public (`libraries.public_at`, Shared's list, the globe) shows in Public
  (`GET /v1/shared/feed`, `frontend/src/features/shared/PublicFeed.tsx`). Its feed token only reads (`publicToken`,
  `server/src/lib/shelf.ts`); only an owner or a made-to-share key holder flips it.
- A public library with no name shows as its short id's shared library (`publicTag`, the id's first 6 characters;
  `feedName`, `features/shared/facts.ts`).
- Renaming a library of the reader's own, in Shared's list or in Public (`renameLibrary`, `data/shelf.ts`) names it
  everywhere: their own by the synced setting, one made only to share by `POST /v1/shared/name`.
- On phones (up to 720px) the Personal | Shared | Public switch is one button that opens the other two
  (`frontend/src/components/LibraryPick.tsx`).

## Copies, and asking to change the original

- Saving from Public makes the reader's own copy (`libraries.copy_of`, `POST /v1/shared/copy`): it takes in what the
  original adds (`copied_books`, fed) and keeps what it loses.
- To change the original the reader asks (`/v1/shared/ask`, a note up to 500 characters); the owner answers under that
  library in Shared's list (`/v1/shared/answer`: yes, no, take back), and a yes is a grant of their own
  (`library_grants`, `grantToken`, access `grant`): add and remove only, never the key, the public switch or a rename.
- The ask and its yes are for the asker's own library (`asker_id`): others with the copy's key only read.
- Saved again, the reader gets the copy they asked from back.
- Taken out of Public, every yes and ask on it ends; copies keep what they have, and only its key holders change it.
- Anyone who may change a library takes books out (`/v1/shared/remove`, Select then Remove).

## Add to

- Add to (`frontend/src/features/add/AddTo.tsx`, sums in `places.ts`): one ticked list of every library the reader may
  change, opened from a card's ⋯ (Libraries), Select, the plus on someone else's card, or a manga's page
  (`openSeriesAddTo`, App.tsx: a series not in My manga goes in as Personal is ticked).
- A tick puts the books in at once, an untick takes them out. A tick goes now or shows its error; an untick fetches
  the library first.
- A reader's own unshared upload may go into a library they may change (`library_items.from_uploader`,
  `/v1/shared/add`).
- A Public row's book cover opens its window (`features/shared/PublicBook.tsx`: Read, Add to, In Personal), a manga
  its chapters; Read makes a copy here, not shared.
