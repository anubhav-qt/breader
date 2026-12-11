# The voice eval

A golden set for reading aloud: 25 cases in `evals/voice/cases.json`, each said 3 times the way
the reader says it, then graded. Any change to how Phonon reads (pauses, loudness, text prep,
seed or temperature) runs it first and after. Why it exists: `docs/voice-natural-research.md`.

## Run it

```bash
npm run eval:voice -- --against evals/voice/results/dev.json
```

- `--only <id>` one case, `--runs <n>` other than 3, `--save <name>` keeps `results/<name>.json`.
- `--against <file>` lists every case that passed all its runs there and doesn't now, and exits 1
  on any, or on a lower score. That list is the regression report.
- Mac only (Apple silicon): Whisper runs on MLX. Needs `uv`; the first run fetches `mlx-whisper`
  (pinned in `run.ts`) and, if it isn't cached, Whisper large-v3-turbo (about 1.6 GB).
- Phonon's files come from where the server gets them (`server/src/speech/files.ts`) into
  `evals/voice/.files/`; the sound it made stays in `evals/voice/out/` to listen to. Both ignored.
- Grader tests: `npx vitest run evals/voice`. Type check: `npx tsc -p evals/voice`.

## How a case is said

`speak.ts` uses the app's own code, never a copy: `sentencesIn` (`reader/sentences.ts`), `inTwo`
for spoken lines in other voices (`voice/two.ts`), Phonon as `shared/src/speech.ts` runs it, and
each clip framed as the player plays it (`framed`, `voice/frame.ts`), at 1x. A change has to go
through those, or before them, for the eval to hear it. Not covered: audiobooks (`joined`), the
browser's own voice, the moment a phone takes to start each clip.

## Graders, strictest first

1. Gaps (code): seconds of quiet where two pieces meet, by kind: inside a sentence, between
   sentences, paragraphs, or past a scene break (`* * *`). Ranges in `targets.json`.
2. Loudness (code): each voice's speech level in dB, within `targets.json`'s tolerance.
3. Words (Whisper large-v3-turbo, another family than Phonon): `say` (any one way of each must be
   heard), `never` (none may be), `maxWer` (word error rate). Each voice's turn is heard alone, as
   Whisper drops a line it hears twice.

Whisper writes numbers its own way ("the eighth" as VIII), so a word check proves the right thing
was said, not its style. It was checked against speech made wrong on purpose: each case's `wrong`
text runs every time, and the run fails if the word checks pass any of them.

## Baseline (dev, 2026-12-11, `results/dev.json`)

Score 52, the same in all 3 runs; 6 of 6 wrong readings caught. Fails today: every gap case (all
gaps 0.66 to 1.04 s), every loudness case (voices -16.4 to -23.5 dB), "St. James St." heard as
"Saints", and "WWII" said letter by letter. Phonon takes about 9.7x faster than speech on the Mac.

## Adding a case

Every slip heard by ear becomes a case before it's fixed. Add it to `cases.json` with a `wrong`
text where the word checks need proving, run it alone, then save a new `dev.json` once merged.
