import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { MangaFound } from '@breader/shared/manga';
import { Modal } from '../../components/Modal';
import { wantCover, type ShelfItem } from '../../data/useLibrary';
import { importing, useImport } from './importState';
import { PickSeries } from './PickSeries';
import { copiesOf } from './series';
import './lists.css';

interface Props {
  /** The reader's series, to show each to check as it is in My manga. */
  books: ShelfItem[];
  onClose: () => void;
  /** The series on their list after all: it syncs from now on. */
  onKeep: (id: string) => void;
  /** Not the series on their list, and none in its place: out of My manga, with Undo. listed: its title on the list. */
  onDiscard: (id: string, listed: string) => void;
  /**
   * Another series in its place, where it was read to and where it sits on the list; gives its id.
   * adult: 18+ series may be put in.
   */
  onReplace: (id: string, found: MangaFound[], adult: boolean) => Promise<string>;
  /** The languages (MangaPrefs.lang) and 18+ Browse searches with. */
  lang: string;
  adult: boolean;
}

/** Not a double click's second click: the rows move up under the pointer as one goes. */
const once = (click: MouseEvent) => click.detail <= 1;

/**
 * The series an import found by name alone, each kept, or not it: then the closest the sites find
 * for it, a search, or Discard (PickSeries.tsx). Then those no site has.
 */
export function CheckList({ books, onClose, onKeep, onDiscard, onReplace, lang, adult }: Props) {
  const { unsure, missing } = useImport();
  /** The series being looked for again: Not it. */
  const [notIt, setNotIt] = useState<string | null>(null);
  const rows = unsure.flatMap((u) => {
    const book = books.find((b) => b.id === u.id);
    if (!book) return [];
    return [{ book, listed: u.title }];
  });

  const listedIds = rows.map((r) => r.book.id).join(' ');
  useEffect(() => {
    if (listedIds) listedIds.split(' ').forEach(wantCover);
  }, [listedIds]);

  // The server syncs a series only once it's kept (Settings, Connect Trackers): each check goes with
  // the library's other changes, so one made offline is sent when it's back.
  const discard = (id: string, listed: string) => {
    setNotIt(null);
    onDiscard(id, listed);
  };
  const replace = async (id: string, found: MangaFound[], withAdult: boolean) => {
    await onReplace(id, found, withAdult);
    importing.checked(id);
    setNotIt(null);
  };

  // Nothing left to check and nothing missing: it's done.
  const empty = rows.length === 0 && missing.length === 0;
  const closeNow = useRef(onClose);
  closeNow.current = onClose;
  useEffect(() => {
    if (empty) closeNow.current();
  }, [empty]);

  const looking = rows.find((r) => r.book.id === notIt);
  if (looking) {
    const id = looking.book.id;
    // An 18+ series is looked for among 18+ series, whatever Browse shows.
    const withAdult = adult || !!looking.book.adult;
    return (
      // Closing it goes back to Check.
      <Modal title="Not it" onClose={() => setNotIt(null)} width={460} className="il">
        <PickSeries
          key={id}
          listed={looking.listed}
          current={copiesOf(looking.book.url)}
          lang={lang}
          adult={withAdult}
          onPick={(found) => replace(id, found, withAdult)}
          onDiscard={() => discard(id, looking.listed)}
        />
      </Modal>
    );
  }

  return (
    <Modal title="Check" onClose={onClose} width={460} className="il">
      {rows.length > 0 && (
        <ul className="il-rows">
          {rows.map(({ book, listed }) => (
            <li key={book.id} className="il-row">
              <span className="il-cover" style={{ backgroundImage: book.coverUrl ? `url("${book.coverUrl}")` : undefined }} aria-hidden="true" />
              <span className="il-names">
                <span className="il-title">{book.title}</span>
                {listed !== book.title && <span className="il-listed">{listed}</span>}
              </span>
              <button type="button" className="btn btn-quiet il-keep" aria-label={`Keep ${book.title}`} onClick={(click) => { if (once(click)) onKeep(book.id); }}>Keep</button>
              <button type="button" className="btn btn-ghost il-remove" aria-label={`Not it: ${book.title}`} onClick={(click) => { if (once(click)) setNotIt(book.id); }}>Not it</button>
            </li>
          ))}
        </ul>
      )}
      {missing.length > 0 && (
        <>
          <h3 className="il-head">Not found</h3>
          <ul className="il-missing">
            {missing.map((title, i) => <li key={`${i}-${title}`}>{title}</li>)}
          </ul>
        </>
      )}
      <div className="il-actions">
        <button type="button" className="btn btn-primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}
