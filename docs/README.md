# Docs

One line for each. The map of the whole codebase is `CLAUDE.md`; small and later work is `TODO.md`.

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
- [voice-eval.md](voice-eval.md): the golden set for reading aloud.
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

## History

Finished or overtaken, kept for the why.

- [backend-design.html](history/backend-design.html), [design-spec.html](history/design-spec.html): the original designs. Code comments
  that say "backend design §" or "design spec" mean these.
- [tts-research.md](history/tts-research.md): how Phonon was found.
- [infra-plan.png](history/infra-plan.png): an early plan of the servers.
