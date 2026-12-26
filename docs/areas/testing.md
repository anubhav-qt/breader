# Testing

Where the tests run, the browser tests, the golden sets and load tests. Main folders:
`server/test/`, `e2e/`, `evals/`, `infra/load/`.

Every command: [AGENTS.md](../../AGENTS.md), Commands.

## Where they run

- Tests run from the Docker test stack, not this checkout (see the owner's memory notes).
- Server tests: `npm test -w server` (needs the stack). App tests: `npm test -w frontend`.
- Lint: `npm run lint`, the root's `eslint.config.mjs` for the server, shared, ai, evals and `e2e/`, the app's own after it.
- Every check runs on the owner's Mac, before a ship (`infra/ship.sh`): no GitHub CI, no Dependabot. `npm test` covers the
  server, app, marker and infra.

## Browser tests

- `npm run test:browser` (`e2e/`) walks the built app as a reader would; a change to the reader, sync or login runs
  it.
- `immersive.spec.ts` and `say-as.spec.ts` listen to a real voice, so they need the voice files: `npm run voices -w frontend`
  once (1.2 GB, kept out of git). `infra/ship.sh` fetches them first.
- Each test's reader makes a library at an address of its own (`help/test.ts`): the server lets one address make 50 an
  hour, and the suite makes more.
- Each journey runs in Chrome and in Safari's engine (`e2e/playwright.config.ts`, projects). Safari's takes no finger
  from outside, so a swipe there is told to the page (`safariFinger`, `book.spec.ts`).

What they walk through: [holding-up.md](../holding-up.md), Journeys in a browser.

## Golden sets

- The golden sets (`evals/`, `docs/evals.md`): a book's language, 18+ books, same series, who says what. Any change to
  one of their prompts or models runs its set first and after (`npm run eval:lang` and the like); none has a baseline
  yet.

The voices have their own, run before any change to how Phonon reads: [voices-and-panels.md](voices-and-panels.md). So do
PDFs, run before any change to how they're read (`npm run eval:pdf`): [pdf-reading.md](../pdf-reading.md).

## Load tests

- Load tests: `infra/load/` (run inside Docker's network): `readers.mjs` for the API, `voices.mjs` for the engine.
  How-to and numbers in `docs/load-tests.md`.
