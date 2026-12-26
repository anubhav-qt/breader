# Voices and panels

Reading aloud, a book's language, audiobooks and manga panels, on the device and in the engine. Main folders:
`server/src/engine/`, `server/src/panels/`, `shared/src/speech.ts`, `frontend/src/features/reader/`.

Decisions: ADRs [0002](../adr/0002-one-engine.md), [0005](../adr/0005-phonon-voices.md) and
[0006](../adr/0006-book-languages.md).

## On the device or the server

- Reading aloud and finding panels run on the reader's device when it can (`frontend/src/features/reader/able.ts`,
  checked as a book opens, nothing sent). Only a device too weak for one uses the server for it, by itself.
- Two switches: phones and tablets get Read on server in the voice sheet, on by default (`readsOnServer`,
  `voice/prefs.ts`); every device that can find panels gets Panels on server in Aa, in the Panels layout, off by
  default (`serverPanels.ts`).

## The engine

- The ThinkPad's voices and panel model run in the `engine` service (ADR 0002, `docs/adr/0002-one-engine.md`,
  `server/src/engine/`). The API's scheduler hands it each job: reading aloud first, then panels.
- The server image is Debian (`node:24-trixie-slim`) for native ONNX.
- The engine runs a worker for each core but one unless `ENGINE_WORKERS` says (home's 6); panels only as many as
  their threads fit. The admin page's Infra part shows the voice's speed there.
- Engine scheduling lives inside `server/src/engine/serve.ts` (`/v1/submit`, ADR 0008), with a `/v1/run` fallback in
  `server/src/engine/index.ts` for older engines without `info.scheduler` (e.g. Modal before redeploy).

How many cores it gets: [servers.md](servers.md).

## The voices

- Every voice is Phonon (ADR 0005, `docs/adr/0005-phonon-voices.md`, `shared/src/speech.ts`), WebAssembly on one
  thread, the same code on devices and in the engine; letting go of it ends its worker.
- Each clip's first 30 ms fade in (`softStart`): Phonon starts every clip with a small click. A voice already speaking by
  then (the ten newer languages) fades in over 10 ms, so its first letter stays whole.
- English is Phonon 31M: 37 voices, the list shows 25 readers, the 12 character voices are for the AI cast.
- 14 more languages (`LANGS`, `shared/src/voices.ts`) are Phonon 40m, a model each, 123 readers (ADR 0006,
  `docs/adr/0006-book-languages.md`). The language picks the model, never the country (`langFor`): Portugal's and
  Brazil's books read in one, Nynorsk in the Norwegian one.
- Text is cut into sentences by the book's language (`reader/sentences.ts`): its own full stops (。 । ؟), short forms
  (sig., bijv., np.) and how long a piece may be. The first five languages keep one set of rules.
- Japanese has no spaces: two letters count as a word (`lib/words.ts`), and the browser cuts the words that light up.
- Chrome cuts a letter straight down where the lit colour ends, so words in italics get a shadow with no blur, the
  letter whole in its own colour (`narrate-lean`, `light` in `narration.ts`). Never in Safari: it cuts nothing, and
  that light would take the words' colour away (`e2e/tests/italics.spec.ts`).
- The ten newer languages' lines are made ready before Phonon reads them (`shared/src/spoken-newer.ts`): each rule there
  is a slip the voice eval heard. A Japanese word's furigana is drawn over it, no part of the text, and said in its
  place (`books/furigana.ts`).
- How fast a language's voices speak at 1x is `SPOKEN_WPM` (`shared/src/voices.ts`), measured; every time left and
  audiobook length goes by it.
- Every voice choice is kept per language (`voice/prefs.ts`).
- Only a voice the reader waits on shows as loading (`prepare`, `voice/speaker.ts`). One loaded for a sentence made
  ahead, the cast's next speaker, is quiet (`synth`), or Immersive's controls would come up each time.
- A word tapped while a voice reads is said the reader's way from then on, in every book (`chrome/SayAs.tsx`,
  `voice/sayas.ts`, a synced setting). A name's ending is a word of its own (`voice/tapped.ts`, the endings in
  `shared/src/honorifics.ts`): kept with its hyphen ("-san"), it's said after any name and never changes "San Francisco".
- Japanese names in an English book are spelled for the voice (`withNamesSaid`, `shared/src/japanese-names.ts`), for English
  alone: as written, "Kaede" is heard as "K-day" and "Ayanokoji-san" as "Ayanokoji dash san". A known name has a spelling
  that was measured (`shared/src/japanese-spellings.ts`); any other is spelled a syllable at a time, only with an ending
  ("-san"), as "Arizona" looks Japanese too. The page shows the name as it's written, and the reader's own way
  (`voice/sayas.ts`) always wins. How they were picked: [voice-eval.md](../voice-eval.md), Japanese names.
- Models come from R2 `breader-models` (`infra/models.mjs`). No uploads.
- A new `phonon-tts` changes only its small runtime (`RUNTIME`, `voice/catalog.ts`), never the models. A device fetches it
  by itself, with no download asked about (`missingAll`, `voice/speaker.ts`).
- The player sets the speed.

The voices of the AI's cast are picked by the marker: [ai-marker.md](ai-marker.md).

## A book's language

- A book reads in its own language's voices: the `ai-langs` job (`server/src/jobs/langs.ts`) tells it from a few
  passages (`ai/tools/cli/sample.ts`, its stdout the JSON answer alone) into `library_items.lang`; play waits for it
  (`voice/lang.ts`); another language gets the browser's own voice if it has one (`voice/browser.ts`).
- When a book's language can't be told (`und`: both models unreachable, `ModelsOffline` in `lib/tidier.ts`, or no
  words), the app asks the reader, kept on that device (`chrome/AskLanguage.tsx`); they change it in Read aloud's
  Language step or the book's ⋯ (`langByHand`, `gallery/LanguageField.tsx`).
- Play waits 20 s for a book's language at most, then asks (`voice/lang.ts`).
- A PDF reads as other books do, as text or lit on its printed pages. One with no words to read never names Immersive
  (`setCanLight`, `voice/prefs.ts`), and can't be made an audiobook (`NO_WORDS`, `audiobook/plan.ts`).

## The voice eval

- The voice eval (`evals/voice/`, `docs/voice-eval.md`, `npm run eval:voice`): 25 cases said as the reader says them
  (`sentencesIn` in `reader/sentences.ts`, `inTwo`, Phonon, `framed` in `voice/frame.ts`), 3 runs each, graded by
  gaps, loudness and Whisper's words; `--against evals/voice/results/dev.json` lists what broke. Mac only. Any change
  to how Phonon reads runs it first. Ideas and measurements: `docs/voice-natural-research.md`.

## Audiobooks

- Audiobooks are made on readers' devices only, in Phonon (`MAKER`, `audiobook/made.ts`); old Piper and Kokoro ones
  still play. The server never makes them.

## Panels

- Panels are found ahead only in the Panels layout (`pagesAhead`); elsewhere only on a tap to zoom.
- Kept panels (`page_panels`) from an earlier model round move to `page_panels_archive` as the API starts
  (`archiveOlder`, `server/src/panels/kept.ts`), so readers get only the live round's.
- The owner's accounts (`SPEECH_EMAILS`) get thumbs in the Panels layout: on a panel (`panel_votes`) and on the page
  whole (`page_votes`), also on a page the model gave no panels for (`frontend/src/features/reader/panelVotes.ts`,
  `server/src/routes/panels.ts`).
- Panel votes in Settings turns them off and on, on that device.
- Panel votes only check a round, by their own corners; page votes are to learn from (`ai/panels/README.md`, The
  owner's votes).
