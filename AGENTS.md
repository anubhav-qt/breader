# Breader

A reading app: books, manga, voices. Free to run ($0 hosting, one domain).

## Where things live

- `CLAUDE.md`: the map and the rules everywhere (imports this file).
- `docs/areas/`: how each part works today. Read the one you're about to change.
- `docs/plan.md`: the plan everyone agreed on.
- `TODO.md`: small tasks and later work.
- `docs/adr/`: one file per major decision, nothing smaller.
- `.claude/skills/`: this project's skills. Before a task, look there and use
  any skill whose description fits.

## Commands

- App dev server: `npm run web`
- Start dev Docker stack: `npm run stack` (stop: `npm run stack:down`)
- Build server bundle: `npm run build -w server`
- Server tests (needs Docker test stack): `npm test -w server`
- App tests: `npm test -w frontend`
- Browser tests, the built app and the real API, in Chrome and Safari's engine (needs the stack's Postgres and files): `npm run test:browser`; one engine alone: `-- --project safari`
- Lint: `npm run lint` (the app alone: `npm run lint -w frontend`)
- Full typecheck and app build: `npm run typecheck`
- Generate Drizzle migration: `npm run db:generate -w server`
- API load test (inside Docker network, test stack only): `infra/load/inside.sh --readers 1000 --minutes 2 --ramp 30`
- Voice eval (Mac, needs uv): `npm run eval:voice -- --against evals/voice/results/dev.json`
- Release script: `npm run ship`

## Working rules

### Talking with the human

- Plan as much as you like, but ask the human one decision at a time.
- Ask every question as a quiz: a few options, your pick first and marked
  as recommended, and room for the human's own answer.
- Never take a decision that is not obvious. Ask, with a recommendation.
- Say everything in plain one-liners a child could follow. No emojis.
- Reply length: 5-8 lines total, each 50-100 characters, one idea per line.
- Never guess. Check it first (read it, run it, look at it). If you have
  not checked it, say "not checked yet".

### How work is done

- Plan first. Write code only after every decision is made.
- The goal is not the fastest finish. It is fully tested, production
  ready, well thought out, simple and beautiful.
- Follow a proper engineering standard: tests, reviews of your own work,
  clear names, small pieces.

### Code

- Keep code very simple and easy to read. The most beautiful code is the
  easiest to read and still does the job.
- No one-liners that pack several steps together.
- No clever or nested conditionals where a plain if/else reads better.

### Testing

- Code that works in theory is not done. Test it end to end, profile it,
  and fix the slow parts.
- After the tests pass, plant one mistake at a time (a wrong number, a
  skipped check, a flipped condition) and run the tests. Each mistake
  must make a test fail. If one does not, add a test that catches it.
  Then undo the mistake.

### Docs

- Update an area's file in `docs/areas/` with each change to it, and `infra/README.md` or
  the ADR it touches, so a new session understands the project. Keep `CLAUDE.md` short.
- Everything else goes in `docs/`.
- ADRs only for major changes. Small ones and later work go in `TODO.md`.

### Commits and PRs

- One line only: `<type>: <message>`, where type is feat, fix, chore,
  docs, refactor, test or perf. Straight to the point.
- No em dashes anywhere, ever.
- Only PRs get a longer description.
- Never add AI attribution: no AI co-author lines, no "generated with"
  lines.

### UI

- Every UI component lives in `frontend/src/components/`. Reuse one before
  making a new one.
- Never add text that explains what a component or page does. Let the UI
  show it. That goes for lines under a name, placeholders and hover
  hints too: only names, states, errors, and one line where something
  can't be undone. No counts or facts under a library's name, and no credits: those
  are in `README.md` and `THIRD_PARTY.md`. The admin page too.
- Test every input field and button yourself in a browser, with every
  edge case you can think of: empty, too long, odd characters, double
  clicks, disabled states, fast repeats. Use your own built-in browser
  first if you have one. Only if you do not, use an outside real browser.
