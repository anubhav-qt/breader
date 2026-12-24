import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'motion/react';
import { AI_LABEL, AI_WHY } from '../../books/ai';
import type { BookEdit } from '../../books/types';
import { BOOK_COLORS, colorVars, isPicked, rgbToHex } from '../../data/colors';
import type { ShelfItem } from '../../data/useLibrary';
import { springs } from '../../lib/springs';
import { IconCheck, IconClose, IconList, IconPlus, IconStar, IconTrash } from '../../components/icons';
import { useImportMark } from '../lists/importState';
import { seriesKey, spellSeries, type SeriesName } from './series';
import { SeriesField, type SeriesValue } from './SeriesField';
import { genreIds, joinGenres } from '@breader/shared/genres';
import { GenreField } from './GenreField';
import { ExactCircle, HexField } from './Exact';
import { inkFor, rgbCss, useCoverColour } from './coverColour';
import { Download } from './Download';
import { LanguageField } from './LanguageField';
import { BookAiSwitch } from '../ai/AiStatus';
import { useAiProgress, type AiProgress } from '../ai/progress';
import { setFirstBook, useFirstBook } from '../ai/first';
import { setColoured, useColourCopy, useColoured } from '../manga/coloured';

interface Props {
  book: ShelfItem;
  /** Series in either library, offered as the name is typed. */
  seriesNames: SeriesName[];
  /** Manga has no series: no Series field. */
  noSeries?: boolean;
  anchor: HTMLElement;
  /** The rest of its series in the reader's library, which a genre can go on all at once. */
  others?: ShelfItem[];
  onChange: (patch: BookEdit) => void;
  onChangeOther?: (book: ShelfItem, patch: BookEdit) => void;
  /** Absent for books in someone else's shared library: only they can take them out. */
  onRemove?: (fromKeyboard: boolean) => void;
  /** The libraries the book is in besides the reader's own books, each a chip that opens Add to. */
  libraries?: string[];
  /** Opens Add to for the book. Absent for a book that can't go in a library. */
  onAddTo?: () => void;
  /** Marks it read to the end, or takes that back. Absent for a shared book not started. */
  onFinish?: (finished: boolean) => void;
  /** A series from MangaDex: its chapters, who made them, and the language they're read in. */
  onChapters?: () => void;
  /** Opens Check (features/lists/CheckList.tsx); shown only for a series an import found by name alone. */
  onCheck?: () => void;
  /** The reader has other books the AI reads, so this one can go before them. */
  canFirst?: boolean;
  onClose: () => void;
}

/** Whether the AI does this book before the reader's others; nothing once all of it is ready. */
function FirstSwitch({ bookId, progress }: { bookId: string; progress: AiProgress }) {
  const first = useFirstBook();
  const on = first === bookId;
  // The first look is made up, so nothing shows until the server has said.
  if (progress.known === false || progress.stage === 'done') return null;
  return (
    <div className="ep-share">
      <span className="ep-label" id="ep-first">AI reads this one first</span>
      <button type="button" className="switch" role="switch" aria-checked={on} aria-labelledby="ep-first" onClick={() => setFirstBook(on ? null : bookId).catch(() => {})} />
    </div>
  );
}

/** From the Cover's swatch: the cover's colour once it's read, the cover itself till then. */
function coverSwatch(url: string, rgb: ReturnType<typeof useCoverColour>): CSSProperties {
  if (rgb) return { background: rgbCss(rgb), color: inkFor(rgb) };
  return { backgroundImage: `url("${url}")`, backgroundSize: 'cover', backgroundPosition: 'center 22%' };
}

const WIDTH = 288;
const MARGIN = 12;
/** Swatches per row, as in .ep-swatches. Up and down arrows move a row. */
const COLS = 8;
const MOVES: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLS, ArrowUp: -COLS };

/**
 * Files a book under these genres, or nothing when they're what it already has. The ones it came
 * with (a sharer's picks) are its own again when picked exactly.
 */
function genreEdit(b: ShelfItem, genres: string): BookEdit | undefined {
  if (genres === joinGenres(genreIds(b.genre))) return undefined;
  // Over a guess (gallery/fill.ts), what's picked is kept, even nothing.
  return { genre: !b.guessed?.genre && genres === joinGenres(genreIds(b.addedGenre)) ? undefined : genres };
}

/**
 * A small popover beside the card's corner button: rename, put in a series, file under a genre,
 * recolour, change the language the reader gave it, share, let an AI read along, download a manga to read offline, mark finished,
 * favourite or remove.
 */
export function EditPopover({ book, seriesNames, noSeries = false, anchor, others = [], onChange, onChangeOther, onRemove, libraries = [], onAddTo, onFinish, onChapters, onCheck, canFirst = false, onClose }: Props) {
  const unsure = useImportMark(book.id).unsure;
  const colourCopy = useColourCopy(book.url);
  const coloured = useColoured(colourCopy);
  const ref = useRef<HTMLDivElement>(null);
  // Followed once here, for the AI switch and the one under it; a manga has no AI.
  const progress = useAiProgress(book.id, !!book.ai && book.format !== 'CBZ');
  const [name, setName] = useState(book.title);
  const numText = book.seriesIndex !== undefined ? String(book.seriesIndex) : '';
  const [series, setSeries] = useState<SeriesValue>({ name: book.series ?? '', num: numText });
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const removing = useRef(false);
  const finished = book.progress >= 1;

  useLayoutEffect(() => {
    const a = anchor.getBoundingClientRect();
    const h = ref.current?.offsetHeight ?? 300;
    const left = Math.max(MARGIN, Math.min(window.innerWidth - WIDTH - MARGIN, a.right - WIDTH));
    const below = a.bottom + 8;
    const above = below + h > window.innerHeight - MARGIN;
    setPos({ left, top: above ? Math.max(MARGIN, a.top - 8 - h) : below, above });
  }, [anchor]);

  // Grown since it opened (the AI's steps, as its switch goes on), it moves up as far as it must to stay on screen.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const watch = new ResizeObserver(() => {
      const lowest = Math.max(MARGIN, window.innerHeight - MARGIN - el.offsetHeight);
      setPos((p) => {
        if (!p || p.top <= lowest) return p;
        return { ...p, top: lowest };
      });
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const commitName = () => {
    if (removing.current) return;
    const t = name.trim();
    if (t && t !== book.title) onChange({ title: t });
    if (!t) setName(book.title);
  };
  // An empty name takes the book out of its series; an empty number leaves it unnumbered. A book
  // joining a series takes the library's spelling of it; one already in it can spell it anew.
  const commitSeries = (v = series) => {
    if (removing.current) return;
    const typed = v.name.trim();
    const s = !typed || seriesKey(typed) === seriesKey(book.series ?? '') ? typed : spellSeries(typed, seriesNames);
    if (s !== typed) setSeries({ ...v, name: s });
    const n = v.num.trim() === '' ? undefined : Number(v.num.replace(',', '.'));
    const patch: BookEdit = {};
    if (s !== (book.series ?? '')) patch.series = s;
    if (n === undefined || (Number.isFinite(n) && n >= 0 && n <= 10_000)) {
      if (n !== book.seriesIndex) patch.seriesIndex = n;
    } else {
      setSeries({ ...v, num: numText });
    }
    // A number only stays with a series that's saved, not one guessed from the title.
    if (book.guessed?.series && 'seriesIndex' in patch && !('series' in patch)) patch.series = s;
    if (Object.keys(patch).length) onChange(patch);
  };
  // A rename in progress is kept however the popover closes.
  const commitRef = useRef(() => { commitName(); commitSeries(); });
  commitRef.current = () => { commitName(); commitSeries(); };
  useEffect(() => () => commitRef.current(), []);

  // Focus moves in, so the keyboard carries on here; Escape hands it back to the corner button.
  useEffect(() => { ref.current?.focus({ preventScroll: true }); }, []);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node) || anchor.contains(e.target as Node)) return;
      // The list of genres, opened from here.
      if ((e.target as Element).closest?.('.gp-root')) return;
      onClose();
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      anchor.focus({ preventScroll: true });
      onClose();
    };
    // Only the library scrolling under it: a field following its cursor, or the series list, scrolls
    // too, and so does the page when a phone makes room for the keyboard (the library scrolls in its
    // own panel, never the page).
    const onScroll = (e: Event) => {
      const t = e.target;
      if (t instanceof Element && t.contains(anchor)) onClose();
    };
    // A window turned or made narrower; a phone's keyboard only takes some of its height.
    const width = window.innerWidth;
    const onResize = () => { if (window.innerWidth !== width) onClose(); };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [anchor, onClose]);

  // Tab cycles within the popover rather than leaving for the end of the page.
  const onTab = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab' || !ref.current) return;
    const els = Array.from(ref.current.querySelectorAll<HTMLElement>('input, button:not([tabindex="-1"])'));
    const first = els[0];
    const last = els[els.length - 1];
    const at = document.activeElement;
    if (e.shiftKey && (at === first || at === ref.current)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  };

  // The swatches are one stop for Tab; arrow keys move between them and pick as they go. A book
  // with a cover has From the Cover first: its hero takes its cover's colour until another is
  // picked. A colour picked exactly is none of them: Tab lands on the first, and the arrows start from there.
  const cover = useCoverColour(book);
  const hasCover = !!book.coverUrl;
  const fromCover = hasCover && !book.ownColor;
  const choices: Array<string | null> = [...BOOK_COLORS.map((c) => c.key)];
  if (hasCover) choices.unshift(null);
  let on = -1;
  if (fromCover) on = 0;
  else on = choices.indexOf(book.color);
  const current = Math.max(0, on);
  const choose = (key: string | null) => {
    if (key === null) onChange({ color: undefined });
    else onChange({ color: key });
  };
  const onSwatchKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const move = MOVES[e.key];
    if (!move || (e.target as HTMLElement).tagName === 'INPUT') return;
    e.preventDefault();
    const n = choices.length;
    let next = current;
    if (on >= 0) next = (current + move + n) % n;
    choose(choices[next]);
    (e.currentTarget.children[next] as HTMLElement | undefined)?.focus();
  };

  // The colour's code: the one picked, or the palette's shade in this theme, read off its swatch.
  const [paletteHex, setPaletteHex] = useState('');
  useLayoutEffect(() => {
    if (isPicked(book.color)) return;
    const sw = ref.current?.querySelector('.ep-sw.is-on:not(.ep-any):not(.ep-cover)');
    setPaletteHex(sw ? rgbToHex(getComputedStyle(sw).backgroundColor) ?? '' : '');
  }, [book.color, book.ownColor]);
  let shownHex = paletteHex;
  if (isPicked(book.color)) shownHex = book.color;
  if (fromCover) {
    shownHex = '';
    if (cover) shownHex = rgbToHex(`rgb(${cover.join(', ')})`) ?? '';
  }

  return createPortal(
    <motion.div
      ref={ref}
      className="ep"
      role="dialog"
      aria-label={`Edit ${book.title}`}
      tabIndex={-1}
      onKeyDown={onTab}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? 0, width: WIDTH, transformOrigin: pos?.above ? 'bottom right' : 'top right' }}
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: pos ? 1 : 0, scale: pos ? 1 : 0.96 }}
      exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.12 } }}
      transition={springs.snappy}
    >
      <div className="ep-head">
        <label className="ep-label" htmlFor="ep-name">Name</label>
        <button type="button" className="ep-x" onClick={onClose} aria-label="Close">
          <IconClose />
        </button>
      </div>
      <input
        id="ep-name"
        className="ep-input"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={commitName}
        onKeyDown={(e) => { if (e.key === 'Enter') { commitName(); (e.target as HTMLInputElement).blur(); } }}
        spellCheck={false}
        autoComplete="off"
      />
      {!noSeries && (
        <>
          <label className="ep-label" htmlFor="ep-series">Series</label>
          <SeriesField id="ep-series" value={series} known={seriesNames} inputClass="ep-input" onChange={setSeries} onDone={commitSeries} />
        </>
      )}
      <label className="ep-label" htmlFor="ep-genre">Genres</label>
      <GenreField
        id="ep-genre"
        value={book.genre}
        className="ep-input"
        // A copy of a shared book comes with the sharer's genres; picking them again goes back to theirs.
        added={book.origin || book.source === 'shelf' ? { genres: book.addedGenre, label: 'Sharer’s pick' } : undefined}
        others={others.map((b) => b.genre)}
        onPick={(g) => { const patch = genreEdit(book, g); if (patch) onChange(patch); }}
        onSeries={(g, on) => {
          for (const b of [book, ...others]) {
            const ids: string[] = genreIds(b.genre);
            const patch = genreEdit(b, joinGenres(on ? [...ids, g] : ids.filter((x) => x !== g)));
            if (!patch) continue;
            if (b === book) onChange(patch);
            else onChangeOther?.(b, patch);
          }
        }}
      />
      <div className="ep-label" id="ep-colour">Colour</div>
      <div className="ep-swatches" role="radiogroup" aria-labelledby="ep-colour" onKeyDown={onSwatchKey}>
        {hasCover && (
          <button
            type="button"
            role="radio"
            aria-checked={fromCover}
            aria-label="From the Cover"
            title="From the Cover"
            tabIndex={current === 0 ? 0 : -1}
            className={`ep-sw ep-cover${fromCover ? ' is-on' : ''}`}
            style={coverSwatch(book.coverUrl!, cover)}
            onClick={() => choose(null)}
          >
            {fromCover && <IconCheck />}
          </button>
        )}
        {BOOK_COLORS.map((c) => {
          const i = choices.indexOf(c.key);
          return (
            <button
              key={c.key}
              type="button"
              role="radio"
              aria-checked={i === on}
              aria-label={c.label}
              title={c.label}
              tabIndex={i === current ? 0 : -1}
              className={`ep-sw${i === on ? ' is-on' : ''}`}
              style={colorVars(c.key)}
              onClick={() => choose(c.key)}
            >
              {i === on && <IconCheck />}
            </button>
          );
        })}
        <ExactCircle hex={shownHex} on={on < 0} onPick={(color) => onChange({ color })} />
      </div>
      <HexField hex={shownHex} onPick={(color) => onChange({ color })} />
      <LanguageField book={book} />
      {/* Someone else's book is theirs to mark. */}
      {book.source !== 'shelf' && (
        <div className="ep-share">
          <span className="ep-label" id="ep-adult">18+</span>
          <button type="button" className="switch" role="switch" aria-checked={!!book.adult} aria-labelledby="ep-adult" onClick={() => onChange({ adult: !book.adult })} />
        </div>
      )}
      {/* A series of the reader's own goes to their AniList and MyAnimeList unless they keep it off. */}
      {book.source === 'remote' && !book.sharedOnly && (
        <div className="ep-share">
          <span className="ep-label" id="ep-track">Sync to connected trackers</span>
          <button type="button" className="switch" role="switch" aria-checked={book.tracked} aria-labelledby="ep-track" onClick={() => onChange({ track: !book.tracked })} />
        </div>
      )}
      {/* A series with a copy in colour reads from it here, on this device (features/manga/coloured.ts). */}
      {colourCopy && (
        <div className="ep-share">
          <span className="ep-label" id="ep-coloured">Coloured</span>
          <button type="button" className="switch" role="switch" aria-checked={coloured} aria-labelledby="ep-coloured" onClick={() => setColoured(colourCopy, !coloured)} />
        </div>
      )}
      {onAddTo && (
        <>
          <div className="ep-label" id="ep-libs">Libraries</div>
          <div className="ep-libs" role="group" aria-labelledby="ep-libs">
            {libraries.map((name, i) => (
              <button key={`${i}-${name}`} type="button" className="ep-chip" onClick={onAddTo}><span>{name}</span></button>
            ))}
            <button type="button" className="ep-chip is-go" onClick={onAddTo}><IconPlus /><span>Add to</span></button>
          </div>
        </>
      )}
      {/* A manga's pages are pictures: nothing for an AI to read along. */}
      {/* Once on, on for good: it can't be turned off. Then it says how far the AI has got. */}
      {book.format !== 'CBZ' && (
        <BookAiSwitch
          bookId={book.id}
          color={book.color}
          on={!!book.ai}
          label={AI_LABEL}
          why={book.ai ? undefined : AI_WHY}
          progress={progress}
          onTurnOn={() => onChange({ ai: true })}
        />
      )}
      {/* With more than one book the AI reads, which goes first. */}
      {book.format !== 'CBZ' && book.ai && canFirst && <FirstSwitch bookId={book.id} progress={progress} />}
      {/* A manga read through the laptop: the whole of it, to read offline. */}
      {book.source === 'remote' && <Download book={book} />}
      <div className="ep-actions">
        {onChapters && (
          <button type="button" className="ep-act" onClick={onChapters}>
            <IconList />
            <span>Chapters</span>
          </button>
        )}
        {onCheck && unsure && (
          <button type="button" className="ep-act" onClick={onCheck}>
            <IconCheck />
            <span>Check the match</span>
          </button>
        )}
        {onFinish && (
          <button
            type="button"
            className={`ep-act ep-done${finished ? ' is-on' : ''}`}
            aria-pressed={finished}
            style={colorVars(book.color)}
            onClick={() => onFinish(!finished)}
          >
            <IconCheck />
            <span>{finished ? 'Finished' : 'Mark as finished'}</span>
          </button>
        )}
        <button
          type="button"
          className={`ep-act ep-fav${book.favorite ? ' is-on' : ''}`}
          aria-pressed={book.favorite}
          title={book.favorite ? 'Remove from favourites' : 'Add to favourites'}
          onClick={() => onChange({ favorite: !book.favorite })}
        >
          <IconStar />
          <span>{book.favorite ? 'Favourited' : 'Favourite'}</span>
        </button>
        {onRemove && (
          <button
            type="button"
            className="ep-act ep-remove"
            title="Remove from library"
            onClick={(e) => { removing.current = true; onRemove(e.detail === 0); }}
          >
            <IconTrash />
            <span>Remove</span>
          </button>
        )}
      </div>
    </motion.div>,
    document.body,
  );
}
