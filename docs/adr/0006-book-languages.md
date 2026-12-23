# ADR 0006: Books read aloud in their own language

- Status: accepted 2026-11-28, built 2026-11-29 (d22afd3) and live. Ten more languages built
  2026-12-23, not shipped.
- Goal: a French, German, Spanish or Portuguese book reads aloud in voices of its own language,
  on every device and on the ThinkPad, the same way English does (ADR 0005).

## Decided with the owner

- One Phonon model a language: Phonon 40m fr, de, es and pt (`gradium/phonon-40m-*`, CC BY-NC 4.0,
  fine for a non-commercial app). English stays on Phonon 31M. Credit to Gradium in `README.md` and
  `frontend/public/privacy.html` only.
- Voices: 65 more, Gradium's own for each language (fr 15, de 13, es 25, pt 12), all readers.
  English keeps its 12 character voices; the other languages have none.
- Ten more the same way, once Gradium brought them out (2026-12-10): Arabic, Dutch, Finnish, Hindi,
  Italian, Japanese, Korean, Norwegian, Polish and Swedish. A 40m model each (74.6 MB, CC BY-NC 4.0)
  and every voice its catalogue has for them (6 each, Norwegian and Finnish 5): 160 in all.
- Every voice choice is per language: the reader's pick, the pair, the audiobook voice and the AI
  cast are kept for each language apart (`voice/prefs.ts`).
- A book's language is told once by a model, from a few passages, never the whole book. Codex first,
  NVIDIA as the backup, as the server's other small jobs (`lib/tidier.ts`). Old books are asked too.
- Play before the language is known waits for it, shown as loading; nothing is guessed.
- When it can't be told (Codex and NVIDIA both unreachable, a book with no words, or a file not on
  the server), the reader is asked: one of the languages with voices, or Other. Other
  says "Language not supported yet by Breader." The answer is kept on that device only, until the
  server tells one.
- A language with no voices gets a small card. Where the browser has its own voice for it, the card
  offers Read with this device's voice (Web Speech API); else it only says it isn't supported yet.
- Every model and voice file lives in Breader's R2 bucket `breader-models` (`models.breader.site`).
- The ThinkPad's engine fetches every voice's files ahead while it's quiet (`ENGINE_FETCH_AHEAD=1`).

## How it runs

- The job (`server/src/jobs/langs.ts`, `ai-langs`, wherever the API has a tidier and the sampler):
  a book's file in a library is asked about a few seconds after it comes in, the rest every 30
  minutes, 50 a run. The sampler (`ai/tools/sample.ts`, built to `ai/dist/sample.js`) is its own
  process, as the book parsers need a DOM. One answer per file by SHA-256 (`book_langs`), copied
  into each library's books as `library_items.lang` in a new revision, so sync brings it. `und`
  is a book with no words to tell by (a scanned PDF, `by` none), or one no model could be reached
  about (`ModelsOffline` from `lib/tidier.ts`: every door refused the connection or said 502, 503
  or 504; `by` offline), asked again after 30 minutes. ISO 639-1 codes, 639-3 for a language with
  none. Books only, never manga.
- The app (`frontend/src/features/reader/voice/lang.ts`): samples and remote catalogue books are
  English; an upload waits for `lang`, asking the server again every 3 s while play waits. `und`,
  or no file on the server once asked again, asks the reader (`chrome/AskLanguage.tsx`, the
  audiobook's Language step); the answer is kept by book (`breader.bookLang.v2`), Other as `mis`.
  From v1 every answer came over but Other: a book in Polish was Other then, and is asked again.
  While the server can't tell one (`und`, or no file there), the reader may change it (`langByHand`): Read aloud's
  Language step, the not-supported card's Change language, and Language in the book's ⋯
  (`gallery/LanguageField.tsx`). Changed while it reads, it carries on in the new language (the same one again changes nothing).
- Which voices a code gets (`langFor`, `shared/src/voices.ts`): the language decides, never the
  country, as Phonon has one model a language. `pt-PT` and `pt-BR` both read in Portuguese (its
  voices are Brazilian), `nl-BE` in Dutch, `nb` and `nn` in Norwegian (how well
  it says Nynorsk is not checked by a speaker), and Arabic's own codes (`arz`, `ary`) in Arabic. Danish, Chinese and the rest have none.
- Sentences (`reader/sentences.ts`): the first five languages are cut as before, letter for letter.
  The ten newer ones have their own short forms (`dhr.`, `kl.`, `डॉ.`), end at `。`, `؟` and `।` too
  with no space needed, go on after "3. mai", and are cut at a comma when too long: 220 letters,
  110 in Korean and 90 in Japanese, which take as long to say.
- Words (`lib/words.ts`): Japanese has no spaces, so its words are told by the browser
  (`Intl.Segmenter`) for the light and the say-as tap, and two letters count as one word for lengths
  and time left. Hindi's and Arabic's vowel marks are part of their word.
- What the voice is given (`shared/src/spoken-newer.ts`, the ten newer languages only, in
  `Phonon.say`): each rule is a slip the eval heard. Marks with no sound that open a line go ("… jeg
  vet", ", sa hun"), as several voices said such a line twice. Japanese dots and brackets become a
  pause, a line of 6 letters or more opens with a comma (or "kyo" is heard as "cho"), and a few
  common words every voice misread are given in kana.
- Furigana (`books/furigana.ts`): as an EPUB is opened, a word's reading becomes an attribute that
  reader.css draws over it, so it's no part of the text (it was said and counted twice). The voice,
  the audiobook too, says the reading in the word's place.
- Speed (`SPOKEN_WPM`): words a minute at 1x, measured for each language, 110 (Korean) to 175 (Dutch).
- Voices (`shared/src/voices.ts`): `Lang`, `voicesIn`, `readersIn`, `langOf`, `modelFiles(lang)`.
  Phonon loads the model of the voice's language (`Phonon.load(files, lang)`); one model is held
  at a time on a device, and the engine sizes its memory by the model: 400 MB for English, 425 MB
  for the others (`voiceModel`, `server/src/engine/models.ts`; measured on the Mac about 330 and
  355 MB reading). On 0.8.5 the ten newer models take what French does, 414 to 426 MB for a whole
  Node process, open in 0.15 to 0.2 s, say a first line in 0.2 to 0.3 s and read about 9 times
  faster than speech (Mac, 2026-12-23).
- Clips to hear a voice before it downloads: three parts of a sample in its language
  (`SAMPLES`), made by `server/src/speech/clips.ts` into `frontend/public/voices`.
- AI cast (`ai/tools/casting.ts`): the book's language picks the list the model chooses from
  (`castLang`, `systemFor`); a voice of another language counts as none and is cast again. A book
  cast in English before its language was told gets voices in it at random once it is
  (`voicesForOld`, `marker.ts`).
- Audiobooks are made in the book's language's voice, waiting for it like play, and asking it the same.

## Later

- Left out of Phonon's list on purpose: the multilingual 40m model (one language a model is the
  rule), its previews, and five newer English voices.
- Gradium has newer French and German weights than ours. Not swapped in: they'd need their own eval.
- Known slips, each an eval case that fails: a one-word line said twice in some Polish and Swedish
  voices, Dutch "enz.", and rare kanji in old Japanese novels without furigana
  (`docs/voice-eval.md`).
- Not checked yet: the 40m models' speed and memory on phones and on the ThinkPad, and any of the ten
  newer languages by someone who speaks it.
