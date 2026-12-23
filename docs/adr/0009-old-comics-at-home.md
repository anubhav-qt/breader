# 0009: Comics nobody opens stay on the ThinkPad

Date: 2026-12-23
Status: accepted by the owner, built

## Context

R2 is free up to 10 GB, and Breader spends nothing. On 2026-12-23 it held 10.7 GB. Readers' own comics (CBZ) were
5.7 GB of it, 118 files, and 100 of those (5.0 GB) hadn't been opened for 14 days. The ThinkPad's worker already keeps
a copy of every file (`server/src/mirror/files.ts`).

## Decision

- A comic nobody opened, in any library, for 14 days (`COMIC_HOME_DAYS`) is kept only on the ThinkPad and leaves R2.
- The worker looks every hour (`moveComicsHome`, `server/src/jobs/comics.ts`). It reads the ThinkPad's copy whole first and
  checks it's byte for byte what the reader uploaded; without a whole copy the comic stays in R2.
- Opened, the comic goes back to R2 (`makeComicsBack`, looked for every 3 seconds) and stays for another 14 days. Any
  server can ask for it, as the ask is a time on its row (`blobs.wanted_at`, `askBack`, `server/src/lib/away.ts`).
- The app shows its usual loader and asks again every 2 seconds, for 5 minutes at most (`linkOnceBack`,
  `frontend/src/data/sync.ts`).
- Only comics. Other books are small, and the server's own jobs read them.

## Other options

- Paying for R2: $0 is a rule.
- The voice models somewhere else (GitHub): the owner keeps them in R2, and they are 0.4 GB.
- Sending the comic from the ThinkPad straight to the reader: its upload would be used on every open, and GCP and Azure
  couldn't send it.

## Result

- R2 holds about 5.7 GB after the first run, which leaves room for the new voice models.
- A device that already has the comic opens it as before, offline too. Another waits for the ThinkPad to send it, longer for
  a large one.
- While the ThinkPad is off, such a comic can't be fetched, and the app says so (`home_away`).
- The ThinkPad's disk holds the only server copy of these comics: if it's lost, each is left only on the devices that
  opened it.
