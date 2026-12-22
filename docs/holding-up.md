# How it holds up

What keeps readers' books safe and the app going when something breaks, and where it is in the code.

## This device's library

`frontend/src/lib/store.ts`: a read that fails throws, so a library that couldn't be read is never taken for an empty one and saved over.
Lists that other tabs change go in with `save` (all of it or none, and it throws), files with `set` (kept in memory and said so when the
device is full). The library shows only once it's read; saves wait and are tried again. The last places are also left in localStorage as
the page closes (`data/lastPlaces.ts`), as the browser may give no time to save.
