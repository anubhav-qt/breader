# Reading PDFs

A PDF says where each letter is drawn, and nothing of paragraphs. Breader reads those off its pages once, and the
book is then text like any other: fonts and themes, a voice, Immersive, Find, audiobooks and the AI's marks. The
printed pages stay one choice away, and light up as they're read too.

All of it is plain code in `frontend/src/books/pdf/`, the same on a device and in the marker. No model is asked.

## From letters to a book

| Step | File |
| --- | --- |
| Every letter and where it's drawn, made into words; turned pages, hidden and doubled letters | `page.ts` |
| Hebrew and Arabic, drawn left to right and read the other way | `mirror.ts` |
| Hindi, which a Mac writes in the order it's drawn | `hindi.ts` |
| Numbers down the side of a page's lines, left out | `margins.ts` |
| Words into lines, lines into columns | `lines.ts` |
| Pictures, tables and formulas: each kept as a part of its page, drawn when it's shown | `figures.ts` |
| Page numbers and titles at the top or foot of page after page, left out; headings and a play's speakers there stay | `running.ts` |
| What's usual in this book: letter size, line spacing, its edges (a page of only short speech shows none), how first lines are set in | `measure.ts` |
| Lines into paragraphs, headings, lists, poems, quotes, code, notes and captions | `paragraphs.ts` |
| A paragraph's words joined, and words cut at a line's end made whole, going by how the book writes them elsewhere | `text.ts` |
| Where chapters start: the PDF's own outline, else its headings | `chapters.ts` |
| The HTML, and where each paragraph is on its pages | `book.ts`, `blocks.ts` |

- A PDF whose words can't be told, or with words of its own on under half its pages (a library's stamp isn't its own),
  shows its pages only, with nothing to light or say (`readable`).
- It opens as text, but for scans, slides and picture books (`plain`), which open as printed. The reader changes it in Aa, for each
  book (`pdfShownAs`, `settings.ts`).
- A device keeps the text of its last 20 PDFs (`keep.ts`), so a long one opens at once the next time. Each is known by its
  bytes: the ids PDFs carry stay the same in a changed file.
- Chinese, Japanese and Korean fonts that aren't in the file need pdf.js's letter tables: `pdfFiles.ts` in the app,
  `openPdf.ts` in the marker. `server/Dockerfile` copies them into the image.

## Places, lit words and marks

- A place is kept by its page, as it always was, and turned into a chapter's as the book opens (`places.ts`, `kept.ts`).
  So it holds when paragraphs are found better, and in an older app.
- On the printed page a lit word is found by reading that page again the same way (`pdfWords.ts`), so `page.ts` must
  give the same words each time. `pdfLight.ts` colours them.
- Letters in italics lean out past their own width, so the light reaches over the space beside them (`inkOf`,
  `pdfWords.ts`). Find's strip stays even, and words that run right to left stay as they are.
- A tap there finds the letter under it (`wordNear`), not just the word: a whole line of Japanese is one word.
- The marker gets the same chapters (`ai/tools/extract.ts`), and its file says which page each starts on, so the server
  cuts a reader's notes at the page they've reached (`server/src/lib/ai.ts`).
- Marks name paragraphs and characters. When a PDF reads differently, `ai/tools/reread.ts` moves them, its notes and its
  music onto the new text, letter by letter. No model is asked. It needs the text the marks were made on: the book's
  folder in `ai/work`, or a page for a paragraph, as they all were before.

## Changing how it reads

1. Add a case for what's wrong, and see it fail.
2. Change the code, then run the whole set: `npm run eval:pdf -- --against evals/pdf/results/dev.json`.
3. Raise `READING` (`book.ts`) if any shipped PDF may read differently. Devices read theirs again, and the marker
   moves its marks.

## The golden set

`evals/pdf/`: 85 small PDFs, each with the paragraphs, headings, order and chapters it must give. All exact code, and
the same each time, so each runs once. It takes a few seconds and costs nothing.

- `sources/*.html` are printed by Chrome, and what Chrome can't make is written by hand in `make.ts`.
  `ai/node_modules/.bin/tsx evals/pdf/make.ts --only <id>` makes one again.
- `cases.json` says what each must give. A key it doesn't know fails, so a typo can't pass.
- `--only <id>` runs one, `--save dev` keeps the results.
- The words are written for the set or older than 1929.
