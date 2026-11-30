# Large books: the plan (2026-11-30)

The AI marker must finish every book, however long, without crashing, and say what it's doing.

## What we know (checked)

- Since 05:38 UTC the marker crashes about a minute after each start: out of memory (SIGABRT,
  `node::OOMErrorHandler`, seen in `ai-marker-process`). The heartbeat stops a few seconds in.
- Last crash: Reverend Insanity's cast step, one call to Super VL just sent, then frozen.
- Game Of The World Tree c1-778: 1,642,890 words, 1,264,098 tokens (NVIDIA's refusal, 04:30 UTC),
  so about 0.77 tokens a word. Reverend Insanity: 4,655,271 words, about 3.6 million tokens.
  Super VL and Ultra take 1,000,000. Both books run at once.
- After every restart the balancer forgets how much of a book fits (`FITS` lives in memory,
  `ai/tools/balancer.ts`), so the first try sends the whole book again.
- The digest's first call does too: `nextParts` with keep 1 takes every part left (`digest.ts`).
- `fitOf` (`ai/tools/nim.ts`) misses NVIDIA's "payload is below 26214400 bytes" refusal.
- Every mark, score and notes call for a part sends the book cut to about 85% of the window
  (`context`, `kimi.ts`): near a million tokens a call for a book that's too long.
- The worker sets no heap limit (`infra/compose.yml`), so Node picks one from the machine.
- Research has no time limit on NVIDIA calls (`nimStream`, `nimtools.ts`).
- The exact line that fills memory: found, see Phase 0.

## How it's tested: the ThinkPad, here

Nothing ships until the whole flow works here. One ship at the end, with the final code.

- The marker runs in the Docker test stack on the Mac, in the production image
  (`server/Dockerfile`, `node:24-trixie-slim`, Node 24), started by the worker as on the ThinkPad,
  under a 16 GB limit (owner): the ThinkPad has 22 GB in all, shared with Paribelle, so the
  marker must work in 16 GB, and more only helps. The whole test stack runs with 16 GB, and the
  marker's own heap is set under it from what Phase 0 shows. Node's default heap in 16 GB: not
  checked yet. Docker here has 8.3 GB of the Mac's 32 GB (checked), so it is raised first.
- Its models are stand-ins: a small HTTP server in the stack that answers like NVIDIA and Codex
  (streams, the 1,000,000-token and 25 MB refusals, slow and hung calls). No real keys, the test
  database only, never the production one.
- Its books: the real EPUBs of Reverend Insanity and Game Of The World Tree c1-778 (owner's
  pick), both at once, as on the ThinkPad. Copied read-only from R2 the way `fetchBook` does
  (`GetObjectCommand`, `ai/tools/fetch.ts`, keys from `infra/.env`, never printed) into the test
  stack's files, never into git, and deleted when the work is done.

## Phase 0: see it (before any fix)

1. Reproduce the crash here first: both books, cast step, out of memory. No reproduction, no fix.
2. The heartbeat carries heap used, heap limit and RSS (`process.memoryUsage`,
   `v8.getHeapStatistics`); the admin page warns past 80% of the limit.
3. The marker runs with `--report-on-fatalerror --report-exclude-env --report-compact` into
   `ai/work/reports`. On a crash the worker reads the report's JavaScript stack, puts its top
   frames in `exit.why`, and deletes the file (no env, no secrets in it).
4. The worker keeps the marker's last 20 stdout lines too, and saves them with the crash
   (`exit.last`), so the page shows what it was doing.
5. Write the real cause down here, with a heap snapshot's biggest holders.

**The cause (found 2026-11-30, reproduced here):** in `balancer.ts`, `next()` picked a model while
it had a free place (24), but the place was taken only after the prompt was built, a tick later. All
of a book's parts waiting together passed the check, so about 250 calls went out at once, each
holding about 26% of the book as text: past Node's 4,288 MB heap in a minute.

**The fix:** the place is taken in the same tick it's picked. On top, `memory.ts` lets a call build
its text only while the heap is under 60%, one call looking at a time. Proved in a real small heap
(`test/memory.test.ts`): 60 calls holding more text than it has are all answered, and the same
calls unchecked run out of it. On the Mac both books then ran at 430 to 900 MB of 4,288.

Built: 1 to 5. The top of the report's stack says nothing in an out-of-memory crash
("Unavailable."), so the report's heap use and the last lines are kept instead.

## Phase 1: never build a call bigger than the model takes

1. Before the first try, estimate the book's tokens from its words (a ratio per book, learned
   from each refusal's numbers, words-to-tokens 1.4 till then) and start at the share that fits:
   (window minus the answer) x 0.85 / tokens. A book that fits starts at 1, as now.
2. `FITS` is kept on disk (`ai/work/fits.json`), so a restart starts at the size that fit. Built.
3. `fitOf` reads the 25 MB payload refusal and cuts by bytes; every body is also checked
   against 24 MB before it goes, and cut first if it's over. Built.
4. The digest's first call takes the share that fits, not every part left.
5. Codex: the same estimate against its own window (`CODEX_WINDOW`, `proxy.ts`).

## Phase 2: memory

1. Each job loads its book once and passes it on (`loadBook` today runs again in several places).
2. Each call's text is built once per try and let go after it (no copies held by logs or flights).
3. The marker gets a heap limit the machine can give, set from what Phase 0 shows (owner's yes).
4. Huge books one at a time (owner's yes first: it's a limit).

## Phase 3: each step for a book over the window

- Research: no book text. A time limit on NVIDIA research calls; Codex leads (done).
  The saved research pick that puts NVIDIA first stays until the owner says (owner's yes).
- Cast pass, music plan, notes roster and review: read the digest (as now), its calls cut to fit.
- Marks, scores and notes per part: the digest plus the nearest parts, up to a budget
  (owner picks the budget; today it's about 850,000 tokens a call).
- Check, redo, settle: the parts that hold the lines, cut to fit (as now).
- Voices, store, save: no book text.

## Phase 4: one call can't hold a book up

1. Holding a book after crashes is dropped (owner, 2026-11-30): the marker must not crash.
2. The per-call Stop button (admin page, `POST /admin/calls/stop`). Built.

3. Found on the run of 2026-11-30, built: every part with errors went in one fix call, about 280 parts
   of The World Tree, whose answer could never fit 130,000 tokens, so now 8 to a call. The check was
   made over all the marks for each part (300 times 0.9 s, the event loop held nearly 5 minutes after a
   restart, seen on the admin page as frozen), so one part is checked alone (3 ms). An answer cut off
   twice failed its book, so now it's asked smaller, then the next model. Nemotron leaves out a quote's
   number or adds a gender, a third of The World Tree's errors, put right in code.
4. Why so many marks were wrong, found on the same run: of World Tree's 21,015 quotes 2,775 had no
   mark, and 1,258 marks named quotes that aren't there, though the marks that were there named the right
   speaker (a tag named someone else in 0.2 to 0.6% of lines). Super VL miscounts quotes and paragraphs,
   the check told it only the first 12 missing, and each fix sent whole files again. So a part is asked
   for with all its quotes' numbers, a fix call is shown each quote and bad line with its paragraph and
   answers with only those lines, 5 rounds at most, and what's left is closed in code (`closePart`).
   A settle answer that breaks a part leaves only that part as it was.

Music and Revisit notes had the same holes, closed on 2026-11-30: every entry with a problem went in one
fix call (its answer would be cut off, and every entry lost), a short answer replaced a whole entry, one
bad line dropped the entry or the lines after it, the read-through sent all the notes at once, and a
stop in the middle of a fix was taken as no answer. See `notes.ts`, `notesMend.ts`, `music.ts`, `garbled.ts`.

## Phase 5: prove it

1. Unit tests for each piece above, each with a planted bug it catches.
2. The whole flow here, as above: both books through every step of marks, music and notes,
   a restart in the middle of each step, a hung call stopped from the admin page. Every call under the window and 24 MB, the heap under 80%, nothing lost.
3. A small version of it as an automated test (a made-up book, stand-in models, a small heap),
   so it stays fixed.
4. Server, frontend and ai suites, typechecks, eslint. CLAUDE.md and `infra/README.md` updated in
   the same commit.
5. Ask the owner, ship once, then watch the heartbeat's heap and both books' steps on the admin page.

## Owner's decisions, one at a time

1. Memory: work in 16 GB (answered). The marker's own heap limit, after Phase 0.
2. The real EPUBs here (answered).
3. One huge book at a time: yes or no.
4. The per-part budget for books over the window.
5. Clear the saved research pick so Codex leads research.
