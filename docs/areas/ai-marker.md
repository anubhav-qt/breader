# The AI marker

Marks, cast, music and notes on books, the models they ask, and the server's other small model jobs. Main folders:
`ai/tools/`, `server/src/jobs/`, `shared/src/`.

Why each stage has its model: [codex-plan.md](../codex-plan.md). Long books:
[large-books-plan.md](../large-books-plan.md). The golden sets a changed prompt or model runs:
[testing.md](testing.md). Pages the AI reads: [servers.md](servers.md), Rules a change must keep.

## Which model is asked

- Every marker stage runs on NVIDIA: Nemotron 3.5 Super VL first, tried again, then Nemotron 3 Ultra (the admin picks
  per stage, NVIDIA only).
- Codex (`gpt-6.1-terra` at medium, through the worker's CLIProxyAPI, `ai/tools/proxy.ts`; the proxy never cools Codex
  on its own usage count, a `usage_limit_reached` is only that call's answer, `request-scoped-errors` in
  `jobs/cliproxy.ts`) is the backup: once every NVIDIA model is down it keeps the calls 10 minutes, then NVIDIA is
  asked again (`ai/tools/backup.ts`, `balancer.ts`, `harness.ts`).
- Each model's backoff is one for the whole worker (`ai/tools/cooling.ts`): doubling, jitter, 15 minutes at most
  (Retry-After too); on too many requests the other model takes the calls at once.
- Calls out together that fail count once, and only an answer to a call asked since the last failure clears it.
- NVIDIA takes 12 calls at once, both models and the harness together (`ai/tools/places.ts`); Codex is not counted.
- Codex leads research and gathering a soundtrack, NVIDIA behind it (`CODEX_STAGES`, `shared/src/admin.ts`);
  downloading the tracks is code.
- Casting the voices tries the first model 3 times, the second twice, then Codex (`LEADS`, `ai/tools/casting.ts`),
  from the book's language's voices only (`castLang`).
- A first and second model saved before 2026-11-28 reset to Super VL, then Ultra (`MODELS_ROUND`).
- NVIDIA searches the web through SearXNG (`SEARXNG_URL`), Codex with its own `web_search` on `/v1/responses`
  (`ai/tools/web.ts`). Plan and decisions: `docs/codex-plan.md`.

## The server's small book jobs

- The server's small book jobs (filling in books `jobs/fill.ts`, covers, languages, 18+) ask Codex's `gpt-6.1-terra`
  at medium first, NVIDIA's Super VL as the backup for 10 minutes when Codex is down, on the ThinkPad only
  (`server/src/lib/tidier.ts`). On NVIDIA a low job has its thinking off.

Manga's small jobs: [manga-search.md](manga-search.md). Covers and 18+: [library.md](library.md). Languages:
[voices-and-panels.md](voices-and-panels.md).

## A book too long for a model

- A book too long for a model is cut to fit it: the parts nearest the one being worked on, by the share the model's
  refusal names (85%, the rest for the answer), or by half when it names none, kept per model and book on disk for the
  next calls and restarts (`ai/work/fits.json`, `ai/tools/fits.ts`; `fitOf`, `ai/tools/nim.ts`). A body over 24 MiB is
  cut before it's sent (`MAX_BODY`).
- A call takes its place on a model in the same tick it's picked, and builds its text only once there's memory for it
  (`ai/tools/memory.ts`): while the heap is over 60% full it waits for a call out to end. Why:
  `docs/large-books-plan.md`, Phase 0.
- Whole-book steps (cast pass, music plan, Revisit entries and review) read the book's digest then: notes made in
  order, as many parts at a call as fit, each with the notes so far (`ai/tools/digest.ts`, `digest.json` in the book's
  folder, carried on after a stop).

## Answers put right

- An answer cut off at its longest twice is asked a size smaller.
- A part is asked for with its quotes' numbers listed (`quotesAsked`, `ai/tools/mark.ts`), plain slips are put right
  in code (`mendPart`, `marks.ts`), fix calls take 8 parts and answer with only what's missing or wrong (`fixSome`),
  and what's left is closed in code (`closePart`: bad lines go, a quote no one was found for is unknown), so no slip
  fails a book.
- One part's marks are checked alone (`validate`'s `only`): checking all of them for each part froze the marker.
- Settling unsure marks takes the parts that hold them, in calls that fit (`settleCall`, `ai/tools/mark.ts`).
- After the two settle passes, a line still unsure keeps its best guess without its `?` (`acceptGuesses`,
  `withoutDoubt` in `marks.ts`), so `check --final`'s 3% limit can't fail a book on every try (Freaks: one line in
  all, 100% unsure).
- Music and Revisit notes are guarded the same way: an answer mostly of lines in no shape is asked again
  (`ai/tools/garbled.ts`), near lines and style slips are put right in code (`parseCues`, `ai/tools/notesMend.ts`),
  fixes go 20 entries at a call, an entry or part sent back short only patches what it had, and what's left is closed
  in code (`goodLines`, `clear`, `notes.ts`).
- The AI marker cuts someone else's words quoted inside a line into their voice (`nest`, `ai/tools/marks.ts`) and
  rereads lines whose speech tag names someone else (`ai/tools/tags.ts`).

## Books already marked

- A book with marks on the server is never marked again (`needs`, `ai/tools/marker.ts`), wherever they were made.
- A PDF is marked by the chapters and paragraphs the app reads off its pages (`ai/tools/extract.ts`). When that gets
  better, its marks, notes and music are moved onto the new text with no model asked (`ai/tools/reread.ts`):
  [pdf-reading.md](../pdf-reading.md).
- A new file of a marked book is marked once (`ai/tools/twins.ts`): a model names the marked books with its title
  (Codex first, any language), one whose chapters read word for word for 90% of its words is its twin (a translation
  never is), and the twin's marks, cast, voices, notes and music carry over; only parts with new words are marked
  (`carried.json`).
- A book stopped halfway still takes them; none found is kept (`twin.json`); Redo marks it anew (`dropCarry`).
- A reader's first book (`firstBooks`) gets its music and notes beside other books' marks (`gateOf`).

## Its health

- The marker's health, apart from its live view (`shared/src/health.ts`): it beats every 10 s (`ai-marker-beat`: calls
  out with what streamed back, counts only; what keeps failing; event-loop delay; `ai/tools/health.ts`), the worker
  says how its process is every 30 s (`ai-marker-process`, `server/src/jobs/marker.ts`, a crash named by its error
  output's line, `crashLine`, with its last 20 lines and Node's report of the memory it filled, `markerReport.ts`),
  and on SIGTERM or a crash it saves each book's step, log and calls (`ai-marker-stop`, on disk first in
  `last-stop.json`, sent at the next start).
- The admin page tells frozen, stopped, worker silent, can't report and long calls apart
  (`frontend/src/admin/health.ts`).
- The admin page's Stop call button ends one call (`POST /admin/calls/stop`, `stopCall`, `ai/tools/jobs.ts`): its
  model cools and another is asked.
- The beat carries the heap, said from 80% full.

## What a reader sees of it

- A reader sees the marker's major steps on their own book: `now` on `GET /v1/books/:id/ai` (`server/src/lib/ai-now.ts`),
  taken from the live view in `job_runs`, asked of Supabase once every 3 s a process at most, and `[]` once the marker
  is silent for 3 minutes. Only `AiWork`'s fields ever leave.
- A step's name, share of the whole and `major` are in `shared/src/steps.ts`, for the admin page and readers alike.
- In the open book the meter and its steps are at the top of the voices' sheet (`SheetAi`, `features/ai/AiStatus.tsx`),
  opened by the waveform on the play row. While the AI is at it, each line of that icon has a colour of its own and a
  soft glow passes along them (`is-reading`, `chrome/play.css`).
- One poller asks for a book (`features/ai/asks.ts`), only while the tab shows: every 5 s while it's worked on, every
  20 s while it waits, and no more once all is ready. A lower percent shows only after 3 lower answers in a row, as a
  server a few seconds behind says a task just finished isn't.
- `done` on the same answer lists the finished tasks, though one may have made nothing: a book no one speaks in has marks
  and no voices (`doneWith`, `routes/ai.ts`). Progress goes by `done`, what can be used by `voices`, `music` and `revisit`.

## Steps, stops and files

- Each step, call and digest piece logs its start, end and time (`trace`, `ai/tools/jobs.ts`); text into job_runs is
  made safe for Postgres (`jsonFor`, `server/src/jobs/runs.ts`).
- A stop ends every wait at once (`waitFor`, `ai/tools/jobs.ts`) and never closes parts in code. Docker gives 10 s to
  stop.
- Files are written whole or not at all (`writeText`, `lib.ts`); `book.json` last, as it says a book is fetched.
- Each start makes any file the book's work needs that's missing (`openBook`, `startFiles`, `fetch.ts`).
- Redo step clears the step the book was on when asked (`Job.redo`, `undoStep`, `marker.ts`): the cast starts afresh,
  a long book keeps its digest.
- Commands are read before settings (`control.ts`).
