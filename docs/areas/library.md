# The library

The gallery, the covers and 18+. Main folders: `frontend/src/features/gallery/`, `frontend/src/data/`,
`server/src/jobs/`.

Shared and Public shelves, and Add to: [shared-and-public.md](shared-and-public.md).

## Recent's heroes

- The library (`gallery/Gallery.tsx`), books and manga alike: Recent's heroes (`Hero.tsx`; 1 on phones, 2 from 720px,
  3 from 1180px, `recent.ts`), each filling in patches as it's read (`blots.ts`) with its cover's colour
  (`coverColour.ts`: its edges count more, kept per cover in `breader.coverColours.v1`) unless the reader picked one
  (`ownColor`; From the Cover in the ⋯ clears it). A book's cover counts only once it's checked (`shownCover`).
- A hero's title wraps only between words, in as many lines as fit (4 at most): a word too wide shrinks the title to
  fit, down to 16px, then breaks (`titleFit.ts`, measured in `Hero.tsx`).
- Under 360px a hero's card is 200px tall, the title 22px.
- A hero's title shows its first 5 words and an ellipsis (`firstWords`); the pointer's hint and screen readers get the
  whole name.

## The shelves below

- Below Recent's heroes, one heading is a dropdown (`Groups.tsx`, `shelving.ts`): books by Series, Status, Genre or
  Date, manga by Status, Genre or Date, kept per library on this device, each group a row that scrolls sideways
  (`Row`, `Shelves.tsx`); a manga's status is its list status (`edit.status`), else how far it's read. The magnifier
  beside it filters by title, Recent's too.
- Blank series and genres are guessed (`gallery/fill.ts`), kept until a name, a genre or the order changes, not on
  each saved place.

## Covers

- Covers: outside Recent, every book and manga is the same cover card (`gallery/CoverCard.tsx`): a drawn one when it
  has no cover, buttons on top, how far and its name at the foot. Only covers (Settings, on by default, this device)
  hides how far and the name, but for a drawn card's name.
- A series' stack shows the cover of the book it stands on (`nextIn`, `gallery/series.ts`): the one the reader is at,
  or the first in a shared library.
- Covers load as their cards come near the screen (`useCover`, `data/cover.ts`): the reader's own from this browser,
  shown together (each showing goes through the whole library), someone's shared ones 4 at a time; a manga series'
  from its site, as in Browse.
- A sharer's cover comes small (600x900 WebP, `GET /v1/shared/cover/<id>.webp`, `routes/shelf.ts`), public and kept a
  week, so Cloudflare holds one copy for every device (cached by its `.webp` ending, no Cache Rule).
- A reader's uploaded book shows a new cover only once the model said it's really that book's
  (`server/src/jobs/covers.ts`, once per image in `cover_checks`, marked as `library_items.cover_ok`; `shownCover`,
  `frontend/src/data/library.ts`).
- Covers from before the check (`cover_waits` null) show until a no; `coverOk` on the wire is true, false (waits or
  no) or left out (old). Only a cover a device found and sends waits there; one it fetches keeps the server's word
  (`withCoverKept`, `data/library.ts`). Manga (uploaded too), samples and previews aren't checked.
- Covers go at 512px, behind the server's other model calls (`later`, `lib/tidier.ts`); one with no answer waits 6
  hours. 50 a run, every 30 minutes, or a minute after a full run the model answered in.

## 18+

- 18+: one switch for books and manga in Personal, Shared and Public, always the first icon at the top right
  (`components/AdultSwitch.tsx`, `lib/adultShown.ts`), on by default, kept on this device. Off hides 18+ books and
  series on all three; in Public every library with one on that shelf (`adult` and `adultBooks` in the feed,
  `onFeedShelf`).
- On Browse the icon is Browse's own 18+, the same as the dot under its search: turning either on asks Mixed with
  the rest or Only 18+.
- The mark is `library_items.adult`. A series': the app sets it as it adds one, `jobs/adult.ts` (`manga-adult`, the
  ThinkPad) asks MangaDex or the source for the rest and again each month (`adult_at`). A book's: `jobs/adultBooks.ts`
  (`ai-adult`) asks the tidier (Codex Terra at medium) from its title, author and a few passages, once per file
  (`book_adult`), a few seconds after it comes in.
- A reader marks any card of theirs 18+ or not in its ⋯ (`edit_adult`, `edit.adult`, false kept), over both; shared
  libraries and copies show the sharer's.
- A series in Personal or Shared opens its page whatever Browse's 18+ is (`kept`, `MangaPage.tsx`).
