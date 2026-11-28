import { useState } from 'react';
import type { BookRecord } from '../../books/types';
import { LANG_CHOICES, langByHand, setPickedLang } from '../reader/voice/lang';

/*
 * The language the reader gave a book whose language couldn't be told (reader/voice/lang.ts), to
 * change it: Phonon's languages and Other, as chips. Nothing for a book the server told.
 */

type Book = Pick<BookRecord, 'id' | 'source' | 'lang' | 'fileId'>;

export function LanguageField({ book }: { book: Book }) {
  const [picked, setPicked] = useState(() => langByHand(book));
  if (!picked) return null;
  const pick = (code: string) => {
    setPickedLang(book.id, code);
    setPicked(code);
  };
  return (
    <>
      <div className="ep-label" id="ep-lang">Language</div>
      <div className="ep-libs" role="radiogroup" aria-labelledby="ep-lang">
        {LANG_CHOICES.map((c) => (
          <button
            key={c.code}
            type="button"
            role="radio"
            aria-checked={c.code === picked}
            className={`ep-chip${c.code === picked ? ' is-on' : ''}`}
            onClick={() => pick(c.code)}
          >
            <span>{c.name}</span>
          </button>
        ))}
      </div>
    </>
  );
}
