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
