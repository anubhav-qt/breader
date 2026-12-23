# Docs

One line for each. The map of the whole codebase is `CLAUDE.md`, and each area's facts are in `areas/`; small and later work is `TODO.md`.

## Areas

How each part works today. Read the one you're about to change, and update it with the change.

- [areas/servers.md](areas/servers.md): the servers, how the app picks one, images, addresses from outside.
- [areas/sync-and-data.md](areas/sync-and-data.md): the database and its copies, push and pull, new tables and fields.
- [areas/manga-search.md](areas/manga-search.md): Browse's search, a series' kind, which copies are one series.
- [areas/manga-reading.md](areas/manga-reading.md): the walk, the best copy, a copy that's down, Coloured, downloads.
- [areas/manga-sources.md](areas/manga-sources.md): readers' own sources, their trials and checks, the picker.
- [areas/reader.md](areas/reader.md): opening a book, the notes over the page, keyboard shortcuts.
- [areas/voices-and-panels.md](areas/voices-and-panels.md): reading aloud, languages, the engine, audiobooks, panels.
- [areas/library.md](areas/library.md): Recent's heroes, the shelves, covers, 18+.
- [areas/shared-and-public.md](areas/shared-and-public.md): shared libraries, the public feed, copies, Add to.
- [areas/ai-marker.md](areas/ai-marker.md): marks, cast, music and notes, and which model is asked.
- [areas/admin.md](areas/admin.md): the owner's page and readers' feedback.
- [areas/trackers.md](areas/trackers.md): AniList, MyAnimeList and MangaBaka.
- [areas/app.md](areas/app.md): offline, errors, addresses, crawlers, translation, the guide, What's new.
- [areas/testing.md](areas/testing.md): the tests, golden sets and load tests.

## Running it

- [infra/README.md](../infra/README.md): the local stack, and how production is set up.
- [runbook.md](runbook.md): what broke, how it shows, what to do.
- [incidents/](incidents/README.md): past outages, a page each.
- [holding-up.md](holding-up.md): what keeps books safe and the app going when something fails.
- [load-tests.md](load-tests.md): how to run them, and every measurement.
- [api.md](api.md): every address the API answers, made by a script.
- [system-design.html](system-design.html) ([picture](system-design.png)): the servers and what flows between them.

## Plans and checks

- [plan.md](plan.md): what Breader is, and the scalability plan, built.
- [codex-plan.md](codex-plan.md): which AI does which of the marker's stages, and why.
- [extensions-plan.md](extensions-plan.md): readers' own manga sources.
- [sources-checked-2026-12-05.tsv](sources-checked-2026-12-05.tsv): the trial of the store's sources.
- [large-books-plan.md](large-books-plan.md): how the marker finishes books too long for a model.
- [new-reader-audit.md](new-reader-audit.md): what a first visit finds, and how to test one.
- [evals.md](evals.md): the golden sets, and how to run one.
- [voice-eval.md](voice-eval.md): the golden set for reading aloud.
- [pdf-reading.md](pdf-reading.md): how a PDF is read as text, and its golden set.
- [voice-natural-research.md](voice-natural-research.md): making Phonon read more naturally.

## Big decisions (ADRs)

A new one starts from [template.md](adr/template.md). Each says at its top whether it's built and live.

- [0001](adr/0001-four-servers.md): several servers, one writer, the app picks. Live in part.
- [0002](adr/0002-one-engine.md): one engine for the ThinkPad's voices and panels.
- [0003](adr/0003-pages-in-r2.md): readers' next chapters in R2.
- [0004](adr/0004-multi-cloud.md): free servers on several clouds. Live in part.
- [0005](adr/0005-phonon-voices.md): Phonon is the only voice.
- [0006](adr/0006-book-languages.md): books read aloud in their own language.
- [0007](adr/0007-sync-push-function.md): a reading save in one Postgres function.
- [0008](adr/0008-multi-copy-api.md): four copies of the API, sharing through Redis.
- [0009](adr/0009-old-comics-at-home.md): comics nobody opens leave R2 and stay on the ThinkPad.

## History

Finished or overtaken, kept for the why.

- [backend-design.html](history/backend-design.html), [design-spec.html](history/design-spec.html): the original designs. Code comments
  that say "backend design §" or "design spec" mean these.
- [tts-research.md](history/tts-research.md): how Phonon was found.
- [infra-plan.png](history/infra-plan.png): an early plan of the servers.
