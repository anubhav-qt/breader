# Making Phonon read more naturally: research

Date: 2026-12-11. Research only, nothing built. Measured on the Mac (M-series, Node 24, phonon-tts
0.7.1, Phonon 31M en q8, one thread) with 8 English voices from the local Hugging Face cache.
Scripts were throwaway; the numbers are below.

## What Breader does today

- One sentence per Phonon call (`sentencesIn`, `narration.ts`): cut at `. ! ? …`, long ones at
  220 characters on a comma or space. Cast and 2 voices cut sentences again where a line starts
  or ends (`inTwo`, `voice/two.ts`).
- Text: Phonon's own normaliser with `rewrites: 'default'` (numbers, money, dashed digits, emails,
  urls, abbreviations, elongations), plus the reader's own Say as (`voice/sayas.ts`). Not on:
  Phonon's `all` set, which adds times, dates and phone numbers.
- Every sentence uses temperature 0.3 and the same seed (`shared/src/speech.ts`).
- Playback (`framed`, `voice/speaker.ts`): 0.35 s before the first sound, the clip's own tail
  trimmed by at most what was added in front. Measured: the quiet between two sentences comes to
  0.68 to 0.80 s at 1x, the same after every sentence, paragraph or mid-sentence cut.
- Audiobooks join a paragraph's raw clips (`joined`, `audiobook/audiobooks.ts`): each clip keeps
  its own 0.1 to 0.18 s front and about 0.6 s tail, so every gap is about 0.75 s there too.
- Voices are played as they come: no loudness evening.
- Sound is made about 900 characters ahead (`AHEAD`, `narration.ts`).

## What nuggets_prototype does (web/src/lib/phonon/)

- `prepareSpokenText`: brackets become commas, `/ + &` become words, a long list of
  pronunciation rules (tech words), a full stop added if missing.
- `buildSpeechBeats`: sentences under 32 characters join the one before (if that is under 160),
  long ones split near 210 characters at `, ; :`.
- Pauses by place: 160 to 270 ms after a sentence, 330 to 520 ms after a paragraph (by preset).
- Presets: temperature 0.48 to 0.72 (Breader 0.3), `duration_delta` -0.05 to 0.14 (set at load),
  a different seed per beat.

## What Phonon itself allows (checked in phonon-tts 0.7.1 and the 31M config)

- Per call: temperature and seed only. No SSML, no pitch, no emotion, no pause markup.
- At load: `lang`, `rewrites` (`default`, `all`, `none` or a list of rule names) and the
  config's conditioners: `duration_delta` and `num_speakers` (0, 1, 2; meaning not checked yet).
- Classifier-free guidance is off in the browser build and can't be turned on.
- Phonon splits long text itself into sentence-aligned chunks of about 50 tokens.

## Measured

| Check | Result |
|---|---|
| Speech loudness, 8 voices, one line | -18.6 to -22.4 dB: 3.8 dB apart |
| Sentence length over 5 seeds | 4.48 to 4.64 s at temperature 0.3 and 0.6 alike |
| Speed | 9.5x faster than speech |
| Quiet between sentences in the reader | 0.68 to 0.80 s, every time |

## Ways, ranked (value against cost)

1. Pauses by place. Short after a mid-sentence cut (about 0.15 s), medium after a sentence
   (about 0.3 s), longer after a paragraph (about 0.7 s), longest at a scene break. Goes in
   `framed` (trim the tail to a target, keep the 0.35 s front for speakers) with a `pauseAfter`
   from `narration.ts`, and in `joined` for audiobooks. Weak phones: nothing, it's trimming.
   Test: code measures each gap in the golden set; then the owner listens.
2. Even loudness. One gain per voice, measured once offline into `shared/src/voices.ts`, or each
   clip brought to a set level in the worker (one pass over the samples). Matters most for cast
   and 2 voices, where voices swap mid-paragraph. Weak phones: one pass, tiny. Test: every voice
   within 1 dB of the target by code.
3. Text prep. Turn on Phonon's `all` rewrites (times, dates, phones), and add our own small
   steps: roman numerals in names and chapters (Henry VIII, Chapter IV), brackets as commas,
   dashes and ellipses as pauses, ALL CAPS words. Which of these Phonon already says right: not
   checked yet. Goes in `shared/src/speech.ts` so the engine and devices match. Weak phones:
   regexes, nothing. Test: each case spoken, then transcribed by a speech-to-text model, compared
   to the expected words.
4. Livelier delivery. A seed from each sentence's text (still the same sound for the same text,
   so the server's cache keeps working), and a temperature test between 0.3 and 0.6. Weak phones:
   nothing. Test: speech-to-text error rate must not rise; the owner picks by ear.
5. Join very short sentences ("Nobody came.") to the one before, as nuggets does, so they don't
   sound clipped. Costs: the lit sentence covers two, first sound a little later. Test by ear.

Not worth it now:

- Pitch or speed per speaker inside Phonon: no knob per call; `duration_delta` is per load, so a
  second speed means a second model (about 400 MB more).
- Crossfades: one `<audio>` element per clip is kept for the lock screen (ADR 0005, `speaker.ts`).
- Lookahead: already 900 characters ahead.

## Golden set

Built: `evals/voice/`, explained in `docs/voice-eval.md`. Its baseline adds two real slips found:
"St. James St." is read "Saint James Saints", and "WWII" letter by letter.
