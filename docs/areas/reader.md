# The reader

Opening a book, the notes over the page, and the keys. Main folders: `frontend/src/features/reader/`,
`frontend/src/books/`, `frontend/src/features/keys/`.

Reading aloud and panels: [voices-and-panels.md](voices-and-panels.md). Coloured pages, and a page that fails:
[manga-reading.md](manga-reading.md). The place kept: [sync-and-data.md](sync-and-data.md). The browser tests a change
here runs: [testing.md](testing.md).

## Opening a book

- Loaders are Doto dots (`components/dots.ts`): `Ring.tsx` waits (14 to 30 px, all rings in one frame), `Reveal.tsx`
  opens a book: the ring, and once a book that was waited for is in, the word "breader" written out before it opens (a
  quick open skips it). Less motion: still dots.
- A series' page shows its chapters coming as rows (`features/manga/ChapterSkeleton.tsx`).
- The reader's code loads with the book.
- The search (`chrome/Search.tsx`): the magnifier up top, but on a small screen (`useSmallScreen`) a field in Contents,
  what's found in the chapters' place (`ContentsSearch`). The book is read for it once it's used.
- Books are unpacked only by `books/archive.ts` (limits); the marker opens each in its own process
  (`ai/tools/cli/open.ts`).
- A file the parsers import from outside `books/` also goes in `server/Dockerfile` and `.dockerignore`.
- Right-to-left books only scroll (`onlyScrolling`).
- A PDF with words opens as text, a scan or slides as printed; Aa's Show as switches (`pdfShownAs`, `settings.ts`).
  How its words are found, kept and lit on the page: [pdf-reading.md](../pdf-reading.md).
- Margins (Aa): each choice is a widest text and a least edge each side (`MEASURES`, `textWidth`, `settings.ts`): 12, 24
  and 40 px on a page under 640, 48, 64 and 80 from there. Auto keeps only the narrowest edges clear.
- The open book's AI is followed while it's open (`bookAi.ts`), so its voices, music and Revisit come with no reopen.
  Marks or music made while someone listens wait for the next play (`onceQuiet.ts`).
  Ones that couldn't be fetched are asked for again every 20 s (`loadTill`, `reader/ai.ts`), and wait the same way.
- A Japanese word's reading (furigana) leaves the text as an EPUB opens and is drawn over it (`books/furigana.ts`).

More on unpacking and right-to-left books: [holding-up.md](../holding-up.md), Files made to break us, and Books in any
language and script.

## The notes over the page

- The reader's notes that come and go (the AI's ready line, a plain note, the bar's question, the toast, the touch
  tip, the row's nudge) sit on one floor over the play row, under any box the reader opens, which never moves them;
  one moves only off another, sideways then up (`chrome/Notes.tsx`, `notePlace.ts`).
- A toast that waits for an answer ("You were reading in…") sits in the top line instead, over no words
  (`reader.css`).
- A page turn shows only the new notes.
- The ready line says each part once per book on a device (`useNowReady`, `features/ai/progress.ts`).

## Keyboard shortcuts

- Keyboard shortcuts: Settings, Keyboard shortcuts (`features/keys/Shortcuts.tsx`, mouse devices only). Every key,
  grouped where it works; a reader changes any or adds more (`features/keys/bindings.ts`, `breader.keys.v1`, only the
  changed ones, kept through Log out).
- Logged in, the shortcuts are the account's (`account_keys`, `routes/keys.ts`, `features/keys/account.ts`): a login
  takes the account's, or gives it the device's when it has none; each change goes up (one not sent yet is marked with
  its account; keys for actions an older app lacks go back as they came).
- A key another action has where both work is refused (`holdersOf`); Reset leaves such a key where it is.
- Page keys share with reading aloud, and with a book's actions only the arrows, Space and the like (`PAGE_OWN`).
- A combo is Shift, Alt or Mod held with one key; Mod is Cmd on a Mac, Ctrl elsewhere; Shift and a letter no action
  has works as the letter (`keyOf`).
- Handlers ask `isKeyFor`/`actionOf`, never a key by name; Esc, 0 to 9 and media keys stay fixed.
- The guide shows the current keys.
