# The golden sets

What a model tells Breader, checked against answers known to be right. Any change to a prompt, a
model or how an answer is read runs its set first and after. Reading aloud has a set of its own:
`docs/voice-eval.md`, and so has reading PDFs, where no model is asked: `docs/pdf-reading.md`.

| Set | Run | Asked through | Cases |
| --- | --- | --- | --- |
| A book's language | `npm run eval:lang` | `askLang`, `server/src/jobs/langs.ts` | 47 |
| 18+ books | `npm run eval:adult` | `askAdult`, `server/src/jobs/adultBooks.ts` | 48 |
| Same series | `npm run eval:series` | `makeSame`, `server/src/manga/same.ts` | 37, and 14 with no model |
| Who says what | `npm run eval:speakers` | `markParts` and `settleTwice`, `ai/tools/mark.ts` | 34 passages, 160 lines |

Each set is a folder in `evals/`: `cases.json`, `set.ts` (how a case is asked and graded), `run.ts`
and its tests. The runner is `evals/shared/`. Prompts and parsing are the app's own, never a copy.

## Run one

```bash
npm run eval:lang -- --against evals/lang/results/dev.json
```

- `NVIDIA_NIM_API_KEY` in the environment, for every set. Without it a run stops and says so.
- Language and 18+ ask NVIDIA alone, unless `CLIPROXY_URL` and `ADMIN_TOKEN` are set too: then Codex
  first, as on the ThinkPad.
- Who says what asks NVIDIA's two models in the marker's order, and Codex once both are down if a
  `CLIPROXY_URL` is in the environment or `ai/.env`. Each run names the models that answered.
- Every case is asked 3 times. `--runs <n>` changes that, `--only <id>` asks one case.
- `--save <name>` keeps `results/<name>.json`. `--against <file>` lists every case that passed all
  its runs there and doesn't now, and exits 1 on any, or on a lower score. That is the gate: without
  it a run only reports.
- `--max-calls <n>` caps the calls. Each set has a cap of its own, and a run that reaches it stops
  and saves nothing.
- Each case says its pass rate, time and tokens (calls alone where an answer has no tokens). No
  price is given.
- `--pretend right` or `--pretend wrong` puts a pretend model in the real one's place, with no key
  and no call: it tries the runner, and says nothing about a model.
- The graders' tests run with `npm run test:ai`, types with `npm run typecheck:ai`.

## Graders

All are exact code. No model judges another.

- **Language**: the code the app would keep, or one of several where a case allows it.
- **18+**: yes or no. A wrong no (an adult book shown) and a wrong yes (a book hidden) are counted
  apart.
- **Same series**: every pair of cards must be joined or apart as it should. Two works joined and
  one series left apart are counted apart. What names and sites settle with no model is checked in
  the tests, with a model that joins everything and one that joins nothing.
- **Who says what**: who reads most of each line's letters, and whether a thought is marked as one.
  A passage passes with 90% of its lines right, so in a short one every line. Not covered: finding
  the cast in a book (each case gives it), casting the voices, and long books.

A case marked `open` is wrong today. Its test must fail, so fixing it means taking the mark off.

## Baselines

Not run yet, for all four sets: no real model has been asked, so there are no scores and no
`results/dev.json`. The first real run may show a case that is wrong itself: read each fail before
saving, then keep it with `--save dev`.

## Adding a case

Every wrong answer found by hand becomes a case before it's fixed. Add it to the set's `cases.json`
with an `id` and what it `tests`, then run it alone. The repo is public: no reader's data, and only
passages written for the set or published before 1929. A real modern book gives its title and
author, never its text. 18+ passages stay tasteful.
