import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { BookEdit } from '../../books/types';
import { canRemove, canShare } from '../../data/library';
import type { ShelfItem } from '../../data/useLibrary';
import { Piece } from '../../components/Boundary';
import { IconPlus } from '../../components/icons';
import { lazyPiece } from '../../lib/lazyPiece';
import { ImportProgress } from '../lists/ImportProgress';
import { Groups } from './Groups';
import { Hero } from './Hero';
import { cardAuthor, cardAuthors } from './names';
import { pickedOf } from './picking';
import { heroesFor } from './recent';
import { findSeries, seriesAuthors, type Series, type SeriesName } from './series';
import { SeriesDialog } from './SeriesDialog';
import type { View } from './shelving';
import { TitleHint } from './TitleHint';
import { useElementWidth } from './useElementWidth';
import './gallery.css';
import type { Elements } from '../../lib/elements';

/** A book's edit popover comes in a piece of its own, fetched once the app is idle (App's loadSoon). */
const EditPopover = lazyPiece(() => import('./EditPopover').then((m) => ({ default: m.EditPopover })));

interface Props {
  books: ShelfItem[];
  /** Every series in either library, offered as a series name is typed. */
  seriesNames: SeriesName[];
  now: number;
  /** Which library, for the groups below Recent it keeps. */
  place: string;
  /** The groups below Recent until the reader picks. */
  view: View;
  /** Manga: how far goes by chapter, and no series anywhere, not even in a card's menu. */
  manga?: boolean;
  /** Manga's covers without their titles on them. */
  coversOnly?: boolean;
  /** The panel's id, and the id of the tab that labels it. */
  id: string;
  labelledBy: string;
  /** The other tab is showing: this one waits as it was, scrolled where it was. */
  hidden?: boolean;
  onOpen: (book: ShelfItem, rect: DOMRect) => void;
  onAdd: () => void;
  onEdit: (id: string, patch: BookEdit) => void;
  onRemove: (book: ShelfItem, fromKeyboard: boolean) => void;
  /** Opens Add to for a book: every library it can go in. */
  onAddTo: (book: ShelfItem) => void;
  /** The libraries a book is in besides the reader's own books, for its popover. */
  librariesOf: (book: ShelfItem) => string[];
  /** Absent in the shared libraries, where no one's reading shows. */
  onFinish?: (book: ShelfItem, finished: boolean) => void;
  /** Someone's shared library: puts one of its books in the reader's own. */
  onKeep?: (book: ShelfItem) => void;
  /** Someone's shared library: puts these books of a series in the reader's own at once. */
  onKeepAll?: (books: ShelfItem[], series: string) => void;
  /** A series from MangaDex: its page, for its chapters and their language. */
  onChapters?: (book: ShelfItem) => void;
  /** Opens Check, for a series an import found by name alone. */
  onCheck?: () => void;
  /** What an empty library says, in place of its Add a book or Add a manga button. */
  empty?: Elements;
  /** Picking books to favourite or remove together: the ones ticked. Absent while not picking. */
  picked?: ReadonlySet<string>;
  /** While picking: ticks these books, or takes the tick off when they all have one. */
  onPick?: (books: ShelfItem[]) => void;
  /** Above the books, scrolling with them: a library opened from the public feed's name and Save. */
  head?: Elements;
}

/**
 * The cards show at once, and their colour fades in, only the first time a library of books, and
 * of manga, appears after the page loads. The libraries stay once they've been seen (App.tsx), so switching
 * back to one shows it at once.
 */
const entered = { books: false, manga: false };

/** A book the AI reads that the reader can put first: their own copy, with a file on the server. */
const canBeFirst = (b: ShelfItem) => !!b.ai && b.format !== 'CBZ' && b.source !== 'shelf' && b.source !== 'sample';

/**
 * The library, books and manga alike: Recent, the books read last as heroes in one row (one on
 * phones, two at middling widths, three when wide), then the rest in groups (Groups).
 */
export function Gallery({ books, seriesNames, place, view, manga = false, coversOnly = false, now, id, labelledBy, hidden = false, onOpen, onAdd, onEdit, onRemove, onAddTo, librariesOf, onFinish, onKeep, onKeepAll, onChapters, onCheck, empty, picked, onPick, head }: Props) {
  let shelf: 'books' | 'manga' = 'books';
  if (manga) shelf = 'manga';
  const first = useRef(!entered[shelf]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const [showing, setShowing] = useState<string | null>(null);
  useEffect(() => {
    const t = window.setTimeout(() => { first.current = false; entered[shelf] = true; }, 60);
    return () => window.clearTimeout(t);
  }, [shelf]);
  const picking = !!picked;
  useEffect(() => {
    if (!hidden && !picking) return;
    setEditing(null);
    setShowing(null);
  }, [hidden, picking]);

  const series = useMemo(() => {
    if (manga) return new Map<string, Series>();
    return findSeries(books, 1);
  }, [books, manga]);
  const stacks = useMemo(() => new Map([...series].filter(([, s]) => s.books.length > 1)), [series]);
  // A series' cards all go by the name most of its books give first.
  const authors = useMemo(() => seriesAuthors(stacks, (raw) => cardAuthor(raw).author, cardAuthors), [stacks]);
  const [recentRef, width] = useElementWidth<HTMLElement>();
  const heroes = books.slice(0, heroesFor(width));
  const rest = useMemo(() => books.slice(heroes.length), [books, heroes.length]);
  // The series whose dialog is open, as it is now: edits made in it show at once.
  const open = showing ? [...series.values()].find((s) => s.key === showing) : undefined;
  const openSeries = useCallback((s: { key: string }) => { setEditing(null); setShowing(s.key); }, []);
  const closeSeries = useCallback(() => setShowing(null), []);

  // Kept by card, so the popover stays open when editing a shared book adds it to the library.
  const openEdit = useCallback((b: ShelfItem, anchor: HTMLElement) => {
    const key = b.key ?? b.id;
    setEditing((cur) => (cur?.id === key ? null : { id: key, anchor }));
  }, []);
  const closeEdit = useCallback(() => setEditing(null), []);
  const editingBook = editing ? books.find((b) => (b.key ?? b.id) === editing.id) : undefined;
  // The rest of its series in the reader's library: a genre can go on all of them. Shared books not
  // started are left be, since editing one adds it to the library.
  const editingOthers = editingBook ? series.get(editingBook.id)?.books.filter((b) => b !== editingBook && b.source !== 'shelf') : undefined;

  const panel = { id, role: 'tabpanel', 'aria-labelledby': labelledBy, hidden } as const;

  if (!books.length && head) {
    return (
      <div {...panel} className="gallery">
        {head}
        {empty}
      </div>
    );
  }
  if (!books.length) {
    return (
      <div {...panel} className="gallery is-empty">
        {empty ?? (
          <button type="button" className="btn btn-primary gallery-add" onClick={onAdd}>
            <IconPlus /><span>{` ${manga ? 'Add a manga' : 'Add a book'}`}</span>
          </button>
        )}
      </div>
    );
  }

  // While picking, a card ticks its book, and a series' card or name all of its books, instead of opening.
  let openBook = onOpen;
  let showSeries: (s: Series) => void = openSeries;
  if (picked && onPick) {
    openBook = (b) => onPick([b]);
    showSeries = (s) => onPick(s.books);
  }
  const enter = first.current;
  const heroKey = heroes.map((b) => b.key ?? b.id).join('|');
  return (
    <motion.div {...panel} ref={scrollRef} className="gallery" layoutScroll>
      {head}
      <section ref={recentRef} className="recent" aria-label="Recent">
        {/* "Recent" only means something when more books follow it. */}
        {rest.length > 0 ? <div className="gallery-head"><span>Recent</span></div> : <div className="gallery-top" />}
        <div className="heroes" data-count={heroesFor(width)} style={{ gridTemplateColumns: `repeat(${heroesFor(width)}, minmax(0, 1fr))` }}>
          <AnimatePresence mode="popLayout" initial={false}>
            {heroes.map((b) => (
              <Hero
                key={b.key ?? b.id}
                item={{ key: b.key ?? b.id, book: b, author: authors.get(b.id) }}
                now={now}
                enter={enter}
                manga={manga}
                open={(b.key ?? b.id) === editing?.id}
                picked={pickedOf(picked, [b])}
                layoutKey={heroKey}
                onOpen={openBook}
                onEdit={openEdit}
                onKeep={onKeep}
              />
            ))}
          </AnimatePresence>
        </div>
      </section>
      {manga && <ImportProgress />}
      {rest.length > 0 && (
        <Groups
          books={rest}
          all={books}
          manga={manga}
          series={series}
          authors={authors}
          place={place}
          initial={view}
          root={scrollRef}
          now={now}
          enter={enter}
          editingId={editing?.id}
          picked={picked}
          coversOnly={coversOnly}
          onOpen={openBook}
          onEdit={openEdit}
          onKeep={onKeep}
          onKeepAll={onKeepAll}
          onSeries={showSeries}
        />
      )}
      <AnimatePresence>
        {editing && editingBook && (
          <Piece key={editing.id} onFail={closeEdit}>
            <EditPopover
              book={editingBook}
              seriesNames={seriesNames}
              noSeries={manga}
              anchor={editing.anchor}
              others={editingOthers}
              // By the book's own id: a started shared book's card goes by the sharer's, its copy by its own.
              onChange={(patch) => onEdit(editingBook.id, patch)}
              onChangeOther={(b, patch) => onEdit(b.id, patch)}
              onRemove={canRemove(editingBook) ? (fromKeyboard) => { setEditing(null); onRemove(editingBook, fromKeyboard); } : undefined}
              libraries={canShare(editingBook) ? librariesOf(editingBook) : undefined}
              onAddTo={canShare(editingBook) ? () => { setEditing(null); onAddTo(editingBook); } : undefined}
              // A shared book not started has no reading of the reader's own to finish.
              onFinish={onFinish && editingBook.source !== 'shelf' ? (finished) => onFinish(editingBook, finished) : undefined}
              onChapters={onChapters && editingBook.source === 'remote' ? () => { setEditing(null); onChapters(editingBook); } : undefined}
              onCheck={onCheck ? () => { setEditing(null); onCheck(); } : undefined}
              // Only the reader's own copy can be their first, and only with another book of theirs to go before.
              canFirst={canBeFirst(editingBook) && books.filter(canBeFirst).length > 1}
              onClose={closeEdit}
            />
          </Piece>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {open && (
          <SeriesDialog
            key={open.key}
            series={open}
            authors={authors}
            coversOnly={coversOnly}
            editingId={editing?.id}
            onOpen={onOpen}
            onEdit={openEdit}
            onKeep={onKeep}
            onKeepAll={onKeepAll}
            onClose={closeSeries}
          />
        )}
      </AnimatePresence>
      <TitleHint root={scrollRef} />
    </motion.div>
  );
}
