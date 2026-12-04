import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { ShelfItem } from '../../data/useLibrary';
import { readLocal, writeLocal } from '../../lib/store';
import { springs } from '../../lib/springs';
import { IconCaret, IconCheck, IconChevron, IconClose, IconSearch } from '../../components/icons';
import { CoverCard } from './CoverCard';
import { KeepSeries } from './KeepSeries';
import { pickedOf } from './picking';
import type { Series } from './series';
import { groupsBy, isView, viewsFor, withTitle, type Shelf, type View } from './shelving';
import './groups.css';

/** Covers shown at first, and added as the library scrolls near the last of them. */
const PAGE = 60;

interface Props {
  /** The books below Recent. */
  books: ShelfItem[];
  manga: boolean;
  /** Every series, however few books, by book id. */
  series: Map<string, Series>;
  /** The name a series' cards go by, by book id. */
  authors: Map<string, string>;
  /** Which library: the choice of groups is kept for each, books and manga apart. */
  place: string;
  /** The groups it starts with until the reader picks. */
  initial: View;
  /** The library's scroller, which brings in more covers. */
  root: RefObject<HTMLElement | null>;
  now: number;
  enter: boolean;
  editingId?: string;
  picked?: ReadonlySet<string>;
  coversOnly: boolean;
  onOpen: (book: ShelfItem, rect: DOMRect) => void;
  onEdit: (book: ShelfItem, anchor: HTMLElement) => void;
  onKeep?: (book: ShelfItem) => void;
  /** Someone's shared library: a series' group can put all its books in the reader's own. */
  onKeepAll?: (books: ShelfItem[], series: string) => void;
  onSeries: (s: Series) => void;
}

/** Where a library's choice of groups is kept: books' as before, manga's apart. */
function keyFor(place: string, manga: boolean) {
  if (manga) return `breader.view.manga.${place}.v1`;
  return `breader.view.${place}.v1`;
}

/**
 * Below Recent, the rest of the library in groups. The heading is the dropdown that picks them;
 * the search at its right keeps only the covers whose title has what's typed.
 */
export function Groups({ books, manga, series, authors, place, initial, root, now, enter, editingId, picked, coversOnly, onOpen, onEdit, onKeep, onKeepAll, onSeries }: Props) {
  const key = keyFor(place, manga);
  const views = viewsFor(manga);
  const [chosen, setChosen] = useState<View | null>(() => {
    const v = readLocal<unknown>(key, null);
    if (isView(v, manga)) return v;
    return null;
  });
  let view: View = initial;
  if (chosen) view = chosen;
  // A library with no series yet starts on its status.
  if (!chosen && view === 'series' && !series.size) view = 'status';
  const [query, setQuery] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);

  const pick = (v: View) => {
    if (v === view) return;
    setChosen(v);
    writeLocal(key, v);
    const el = section.current;
    const scroller = root.current;
    if (!el || !scroller) return;
    // Read from the top of the new groups, when the old ones were scrolled past the heading.
    if (el.getBoundingClientRect().top < scroller.getBoundingClientRect().top) scroller.scrollTop = el.offsetTop;
  };

  const shown = useMemo(() => withTitle(books, query ?? ''), [books, query]);
  const groups = useMemo(() => groupsBy(view, shown, { manga, series, now }), [view, shown, manga, series, now]);
  const title = views.find((v) => v.id === view)!.title;
  const id = `${place}-${manga ? 'manga' : 'books'}-groups`;

  return (
    <section ref={section} className="groups" aria-labelledby={`${id}-title`}>
      <div className="groups-head">
        <ViewPick id={`${id}-title`} title={title} views={views} view={view} onPick={pick} />
        <Find query={query} onQuery={setQuery} />
      </div>
      <Walls
        key={view}
        groups={groups}
        manga={manga}
        authors={authors}
        root={root}
        enter={enter}
        editingId={editingId}
        picked={picked}
        coversOnly={coversOnly}
        onOpen={onOpen}
        onEdit={onEdit}
        onKeep={onKeep}
        onKeepAll={onKeepAll}
        onSeries={onSeries}
      />
    </section>
  );
}

interface PickProps {
  id: string;
  title: string;
  views: Array<{ id: View; label: string }>;
  view: View;
  onPick: (v: View) => void;
}

/** The heading, which opens the groups to pick from. */
function ViewPick({ id, title, views, view, onPick }: PickProps) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  // A tap anywhere else closes it; Escape too, back on its button.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

  // Opened, the one picked takes the focus, so the arrows start from it.
  useLayoutEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, [open]);

  // A double click opens it once: its second click would only close it again.
  const toggle = (e: MouseEvent<HTMLButtonElement>) => {
    if (e.detail > 1) return;
    setOpen(!open);
  };

  const choose = (v: View) => {
    setOpen(false);
    button.current?.focus();
    onPick(v);
  };

  const onArrow = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    let to = -1;
    if (e.key === 'ArrowDown') to = (at + 1) % items.length;
    if (e.key === 'ArrowUp') to = (at - 1 + items.length) % items.length;
    if (e.key === 'Home') to = 0;
    if (e.key === 'End') to = items.length - 1;
    if (e.key === 'Tab') setOpen(false);
    if (to < 0) return;
    e.preventDefault();
    items[to].focus();
  };

  return (
    <div className="groups-pick" ref={wrap}>
      <h2 id={id} className="groups-title">
        <button
          ref={button}
          type="button"
          className="groups-drop"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={toggle}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={title}
              className="groups-name"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8, transition: { duration: 0.12 } }}
              transition={springs.smooth}
            >
              {title}
            </motion.span>
          </AnimatePresence>
          <IconCaret aria-hidden="true" />
        </button>
      </h2>
      <AnimatePresence>
        {open && (
          <motion.div
            ref={menu}
            className="groups-menu"
            role="menu"
            aria-label="Group by"
            onKeyDown={onArrow}
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }}
            transition={springs.snappy}
          >
            {views.map((v) => (
              <button
                key={v.id}
                type="button"
                role="menuitemradio"
                aria-checked={v.id === view}
                tabIndex={-1}
                className="groups-item"
                onClick={() => choose(v.id)}
              >
                <span>{v.label}</span>
                {v.id === view && <IconCheck aria-hidden="true" />}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** The search icon, which opens a small field; its ✕ (or Escape) closes it and clears it. */
function Find({ query, onQuery }: { query: string | null; onQuery: (q: string | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const was = useRef(query !== null);

  useEffect(() => {
    const open = query !== null;
    if (open && !was.current) input.current?.focus();
    if (!open && was.current) opener.current?.focus();
    was.current = open;
  }, [query]);

  if (query === null) {
    return (
      <button ref={opener} type="button" className="groups-icon" aria-label="Search" title="Search" onClick={() => onQuery('')}>
        <IconSearch aria-hidden="true" />
      </button>
    );
  }
  return (
    <label className="groups-find">
      <IconSearch aria-hidden="true" />
      <input
        ref={input}
        type="text"
        aria-label="Search"
        placeholder="Search"
        value={query}
        spellCheck={false}
        autoComplete="off"
        enterKeyHint="search"
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.preventDefault();
          onQuery(null);
        }}
      />
      <button type="button" className="groups-icon is-small" aria-label="Close search" title="Close search" onClick={() => onQuery(null)}>
        <IconClose aria-hidden="true" />
      </button>
    </label>
  );
}

type WallsProps = Omit<Props, 'books' | 'series' | 'place' | 'initial' | 'now'> & { groups: Shelf[] };

/** The groups, each its name, how many, and a wall of covers; more covers come as the library scrolls. */
function Walls({ groups, manga, authors, root, enter, editingId, picked, coversOnly, onOpen, onEdit, onKeep, onKeepAll, onSeries }: WallsProps) {
  const [limit, setLimit] = useState(PAGE);
  const end = useRef<HTMLDivElement>(null);
  const total = groups.reduce((n, g) => n + g.entries.length, 0);
  const more = limit < total;

  useEffect(() => {
    const el = end.current;
    if (!more || !el) return;
    const io = new IntersectionObserver((seen) => {
      if (seen.some((s) => s.isIntersecting)) setLimit((n) => n + PAGE);
    }, { root: root.current, rootMargin: '0px 0px 900px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [more, limit, root]);

  let left = limit;
  const shown: Shelf[] = [];
  for (const g of groups) {
    if (left <= 0) break;
    shown.push({ ...g, entries: g.entries.slice(0, left) });
    left -= g.entries.length;
  }

  if (!groups.length) {
    return <div className="gallery-empty groups-none"><p>No match</p></div>;
  }
  return (
    <div className="groups-list">
      {shown.map((g) => {
        const s = g.series;
        const layoutKey = g.entries.map((e) => e.key).join('|');
        // The whole group's count, though its covers come in as the library scrolls.
        const count = groups.find((x) => x.key === g.key)!.meta;
        return (
          <section key={g.key} className="group" aria-label={g.name}>
            <header className="group-head">
              <h3 className="group-name">
                {s ? (
                  <button type="button" aria-haspopup="dialog" onClick={() => onSeries(s)}>
                    <span>{g.name}</span>
                    <IconChevron aria-hidden="true" />
                  </button>
                ) : (
                  <span>{g.name}</span>
                )}
              </h3>
              <span className="group-count">{count}</span>
              {/* A series in someone's shared library: all of it can be kept. */}
              {s && onKeepAll && <KeepSeries name={s.name} books={s.books} onKeepAll={onKeepAll} />}
            </header>
            <div className="cv-wall">
              <AnimatePresence mode="popLayout" initial={false}>
                {g.entries.map((e) => (
                  <CoverCard
                    key={e.key}
                    item={{ key: e.key, book: e.book, author: authors.get(e.book.id) }}
                    words={!coversOnly}
                    manga={manga}
                    number={e.number}
                    enter={enter}
                    open={(e.book.key ?? e.book.id) === editingId}
                    picked={pickedOf(picked, [e.book])}
                    layoutKey={layoutKey}
                    onOpen={onOpen}
                    onEdit={onEdit}
                    onKeep={onKeep}
                  />
                ))}
              </AnimatePresence>
            </div>
          </section>
        );
      })}
      {more && <div ref={end} className="groups-more" aria-hidden="true" />}
    </div>
  );
}
