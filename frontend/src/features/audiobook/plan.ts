import type { BookRecord, LoadedBook } from '../../books/types';
import { readingsIn, saidAs } from '../../books/furigana';
import { openApart } from '../../books/load';
import { collectBlocks, isQuiet } from '../reader/dom';
import type { Lang } from '@breader/shared/voices';
import { sentencesIn, wordsIn } from '../reader/narration';

/*
 * What an audiobook reads: the book's paragraphs and headings in order, each as its sentences, as
 * reading aloud splits them. A part is one of them, made and played as one MP3.
 */

export interface Chapter {
  title: string;
  /** Its first part. */
  from: number;
}

export interface Plan {
  parts: string[][];
  chapters: Chapter[];
  words: number;
}

const NO_WORDS = 'This book has no words to read aloud.';

/** What an audiobook of a book reads, its sentences cut as its language ends them. */
export async function planOf(rec: BookRecord, lang: Lang): Promise<Plan> {
  const book = await openApart(rec);
  try {
    return planned(book, lang);
  } finally {
    book.cleanup?.();
  }
}

function planned(book: LoadedBook, lang: Lang): Plan {
  // Pages with no words behind them: a scan, or a manga.
  if (book.kind !== 'flow') throw new Error(NO_WORDS);
  const parts: string[][] = [];
  const chapters: Chapter[] = [];
  let words = 0;
  for (const section of book.sections) {
    const from = parts.length;
    const doc = new DOMParser().parseFromString(section.html, 'text/html');
    for (const el of collectBlocks(doc.body)) {
      if (isQuiet(el)) continue;
      const text = saidAs(el.textContent ?? '', readingsIn(el)).replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const said = sentencesIn(text, 0, lang).map(([a, b]) => text.slice(a, b).trim()).filter(Boolean);
      if (!said.length) continue;
      parts.push(said);
      words += wordsIn(text);
    }
    if (parts.length > from) chapters.push({ title: section.title || `Part ${chapters.length + 1}`, from });
  }
  if (!parts.length) throw new Error(NO_WORDS);
  return { parts, chapters, words };
}
