import { useRef, useState, type CSSProperties } from 'react';
import { motion } from 'motion/react';
import { useShelfCover } from '../../data/shelf';
import type { ShelfItem } from '../../data/useLibrary';
import { springs } from '../../lib/springs';
import { useImportMark } from '../lists/importState';
import { inkFor, rgbCss, useCoverColour } from './coverColour';
import { cardNames, markFor } from './names';
import { chapterText, progressText, when } from './text';
import { Tools } from './Tools';
import type { GalleryItem } from './types';
import { bookVars } from './vars';
import { canAudiobook } from '../audiobook/made';
import './covers.css';
import './heroes.css';

interface Props {
  item: GalleryItem;
  now: number;
  enter: boolean;
  /** A manga series: how far goes by chapter. */
  manga: boolean;
  /** Its edit popover is open. */
  open: boolean;
  /** Picking books to change together: whether this one is ticked. */
  picked?: boolean;
  /** Changes when cards join or leave Recent: only then do they glide to their new places. */
  layoutKey: string;
  onOpen: (book: ShelfItem, rect: DOMRect) => void;
  onEdit: (book: ShelfItem, anchor: HTMLElement) => void;
  onKeep?: (book: ShelfItem) => void;
}

const join = (...parts: Array<string | false | undefined | 0>) => parts.filter(Boolean).join(' · ');

/** The corner's buttons, which the first line keeps clear of: as Tools shows them. */
function toolsOf(b: ShelfItem, picked: boolean | undefined, keepable: boolean): number {
  const done = b.progress >= 1;
  let n = 0;
  if (picked !== undefined) {
    n = 1;
    if (done) n += 1;
    if (b.favorite) n += 1;
    return n;
  }
  if (b.source !== 'shelf') n += 1;
  if (keepable || done) n += 1;
  if (b.favorite) n += 1;
  if (canAudiobook(b)) n += 1;
  return n;
}

/**
 * Its colour: the one the reader picked, or its cover's, or its own when it has no cover. While
 * the cover is read, the page's card colour stands in.
 */
function colourVars(b: ShelfItem, cover: ReturnType<typeof useCoverColour>, drawn: boolean): CSSProperties {
  if (b.ownColor || drawn) {
    const own = bookVars(b) as Record<string, string>;
    return { '--hero-bg': own['--bc'], '--hero-ink': own['--bc-ink'], ...own } as CSSProperties;
  }
  if (!cover) return { '--hero-bg': 'var(--fill)', '--hero-ink': 'var(--ink)', ...bookVars(b) } as CSSProperties;
  return { '--hero-bg': rgbCss(cover), '--hero-ink': inkFor(cover), ...bookVars(b) } as CSSProperties;
}

/**
 * One of Recent's books or series: its cover at the left, on a card in its colour, and beside it
 * when it was read, its name, its author and how far. The card opens it; the corner's buttons (or
 * a right-click) edit it.
 */
export function Hero({ item, now, enter, manga, open, picked, layoutKey, onOpen, onEdit, onKeep }: Props) {
  const b = item.book;
  const ref = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  useShelfCover(ref, b);
  const [broken, setBroken] = useState(false);
  const cover = useCoverColour(b);
  const mark = useImportMark(b.id);
  const n = cardNames(b, item.author);
  const drawn = !b.coverUrl || broken;

  let eyebrow = when(b, now);
  let foot = progressText(b);
  if (manga) {
    foot = chapterText(b);
  } else if (n.vol) {
    eyebrow = join(`Vol. ${n.vol}`, eyebrow);
  }
  const read = `${Math.round(Math.min(b.progress, 1) * 100)}%`;

  let classes = 'hero tile-slot';
  if (picked) classes += ' is-picked';
  // Found by name alone, it's dashed to check, as the covers below are.
  if (mark.unsure) classes += ' is-unsure';

  let label = `${b.title}, ${progressText(b)}`;
  if (manga) label = `${b.title}, ${chapterText(b)}`;

  return (
    <motion.div
      className={classes}
      style={colourVars(b, cover, drawn)}
      // The library's first appearance is there at once; a book added or put back later settles in place.
      initial={enter ? false : { opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.2 } }}
      transition={springs.smooth}
      layout="position"
      layoutDependency={layoutKey}
    >
      <div
        ref={ref}
        className="hero-card"
        style={{ '--tools': toolsOf(b, picked, !!onKeep && b.source === 'shelf') } as CSSProperties}
        onContextMenu={(e) => {
          if (!moreRef.current) return;
          e.preventDefault();
          if (!open) onEdit(b, moreRef.current);
        }}
      >
        <span className="hero-art" aria-hidden="true">
          {drawn ? (
            <span className="cv-drawn">
              <span className="cv-by">{n.author}</span>
              <span className="cv-mark">{markFor(n.title, n.vol)}</span>
            </span>
          ) : (
            <img src={b.coverUrl} alt="" draggable={false} decoding="async" onError={() => setBroken(true)} />
          )}
        </span>
        <span className="hero-face" aria-hidden="true">
          <span className="t-eyebrow">{eyebrow}</span>
          <span className="t-title hero-title">{n.title}</span>
          {n.author && <span className="t-author">{n.author}</span>}
          <span className="hero-foot">
            <span className="cv-line"><span style={{ width: read }} /></span>
            <span className="t-meta">{foot}</span>
          </span>
        </span>
        <button
          type="button"
          className="tile-hit"
          data-id={b.id}
          aria-label={label}
          aria-pressed={picked}
          onClick={(e) => onOpen(b, (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect())}
        />
        <Tools book={b} open={open} picked={picked} moreRef={moreRef} onEdit={onEdit} onKeep={onKeep} />
      </div>
    </motion.div>
  );
}
