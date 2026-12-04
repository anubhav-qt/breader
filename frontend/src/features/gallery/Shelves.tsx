import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { ShelfItem } from '../../data/useLibrary';
import { IconBack, IconChevron } from '../../components/icons';
import { CoverCard } from './CoverCard';
import { KeepSeries } from './KeepSeries';
import { pickedOf } from './picking';
import { finishedIn, type Series } from './series';
import type { Shelf } from './shelving';
import './shelves.css';

/*
 * A shelf as a row that scrolls sideways: each of the library's groups (Groups.tsx) and the public
 * feed's libraries (features/shared/PublicFeed.tsx).
 */

/** Cards a row starts with, and adds as it nears its end. */
const PAGE = 20;

interface ListProps {
  /** The name a series' cards go by, by book id. */
  authors: Map<string, string>;
  enter: boolean;
  editingId?: string;
  picked?: ReadonlySet<string>;
  onOpen: (book: ShelfItem, rect: DOMRect) => void;
  onEdit: (book: ShelfItem, anchor: HTMLElement) => void;
  onKeep?: (book: ShelfItem) => void;
  onKeepAll?: (books: ShelfItem[], series: string) => void;
  onSeries: (s: Series) => void;
  coversOnly?: boolean;
}

type RowProps = ListProps & {
  shelf: Shelf;
  /** What its name opens, where it isn't a series: a library in the public feed (features/shared/PublicFeed.tsx). */
  onName?: () => void;
  /** Manga: how far each is read goes by chapter. */
  manga?: boolean;
};

/** One shelf: its name, how many, arrows, and its cards in a row that scrolls sideways. */
export function Row({ shelf, authors, enter, editingId, picked, onOpen, onEdit, onKeep, onKeepAll, onSeries, onName, manga = false, coversOnly = false }: RowProps) {
  const row = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(PAGE);
  const [ends, setEnds] = useState({ start: true, end: true });
  const total = shelf.entries.length;
  const entries = shelf.entries.slice(0, shown);

  const check = useCallback(() => {
    const el = row.current;
    if (!el || !el.clientWidth) return;
    const left = el.scrollLeft;
    const max = el.scrollWidth - el.clientWidth;
    // Within a screen of the end: the next cards come in.
    if (shown < total && left > max - el.clientWidth) setShown((n) => Math.min(total, n + PAGE));
    const start = left <= 1;
    const end = left >= max - 1 && shown >= total;
    setEnds((was) => (was.start === start && was.end === end ? was : { start, end }));
  }, [shown, total]);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    check();
    return () => ro.disconnect();
  }, [check]);

  const go = (dir: 1 | -1) => {
    const el = row.current;
    if (!el) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollBy({ left: dir * Math.max(160, el.clientWidth - 120), behavior: still ? 'auto' : 'smooth' });
  };
  const s = shelf.series;
  const layoutKey = entries.map((e) => e.key).join('|');
  let openName = onName;
  if (s) openName = () => onSeries(s);

  return (
    <section className="shelf" aria-label={shelf.name}>
      <header className="shelf-head">
        <h3 className="shelf-name">
          {openName ? (
            <button type="button" aria-haspopup={s ? 'dialog' : undefined} onClick={openName}>
              <span>{shelf.name}</span>
              <IconChevron aria-hidden="true" />
            </button>
          ) : (
            <span>{shelf.name}</span>
          )}
        </h3>
        {/* A series in someone's shared library: no one's reading shows, but all of it can be kept. */}
        {s && onKeepAll ? (
          <span className="shelf-meta"><KeepSeries name={s.name} books={s.books} onKeepAll={onKeepAll} /></span>
        ) : (
          <span className="shelf-meta">{shelf.meta}</span>
        )}
        <span className={`shelf-nav${ends.start && ends.end ? ' is-idle' : ''}`}>
          <button type="button" className="shelf-arrow" aria-label={`Back through ${shelf.name}`} disabled={ends.start} onClick={() => go(-1)}>
            <IconBack />
          </button>
          <button type="button" className="shelf-arrow" aria-label={`On through ${shelf.name}`} disabled={ends.end} onClick={() => go(1)}>
            <IconChevron />
          </button>
        </span>
      </header>
      <motion.div ref={row} className="shelf-row" data-start={ends.start || undefined} data-end={ends.end || undefined} onScroll={check} layoutScroll>
        <AnimatePresence mode="popLayout" initial={false}>
          {entries.map((e) => {
            const stack = e.stack;
            return (
              <CoverCard
                key={e.key}
                item={{ key: e.key, book: e.book, author: authors.get(e.book.id) }}
                words={!coversOnly}
                manga={manga}
                number={e.number}
                stack={stack && { name: stack.name, count: stack.books.length, finished: finishedIn(stack) }}
                enter={enter}
                open={!stack && (e.book.key ?? e.book.id) === editingId}
                picked={pickedOf(picked, stack ? stack.books : [e.book])}
                layoutKey={layoutKey}
                onOpen={stack ? () => onSeries(stack) : onOpen}
                onEdit={onEdit}
                onKeep={onKeep}
              />
            );
          })}
        </AnimatePresence>
      </motion.div>
    </section>
  );
}
