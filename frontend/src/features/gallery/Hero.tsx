import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement, type RefObject } from 'react';
import { animate, motion, useMotionValue } from 'motion/react';
import { useCover } from '../../data/cover';
import type { ShelfItem } from '../../data/useLibrary';
import { springs } from '../../lib/springs';
import { coverErrorOr } from '../../lib/coverMove';
import { useImportMark } from '../lists/importState';
import { blotsFor, maskFor, radiiFor } from './blots';
import { inkFor, rgbCss, useCoverColour } from './coverColour';
import { cardNames, markFor } from './names';
import { chapterText, progressText, when } from './text';
import { firstWords, linesIn, piecesOf, sameFit, titleSize, type Fit } from './titleFit';
import { Tools } from './Tools';
import type { GalleryItem } from './types';
import { useSize } from './useSize';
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

interface FaceProps {
  eyebrow: string;
  /** Its name as shown: the first words only (firstWords). */
  title: string;
  /** Its whole name. */
  full: string;
  author?: string;
  foot: string;
}

/**
 * Its words: when, its name, its author, and how far. Drawn twice, once in the page's colours and
 * once in its own over the patches, so they read over both.
 */
function Face({ eyebrow, title, full, author, foot }: FaceProps): ReactElement {
  // A shortened title keeps its whole name for the pointer's hint (TitleHint.tsx).
  let whole: string | undefined;
  if (full !== title) whole = full;
  return (
    <span className="hero-face" aria-hidden="true">
      <span className="t-eyebrow">{eyebrow}</span>
      <span className="t-title hero-title" data-full={whole}>{title}</span>
      {author && <span className="t-author">{author}</span>}
      <span className="hero-foot">
        <span className="t-meta">{foot}</span>
      </span>
    </span>
  );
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

function setMask(el: HTMLElement, mask: string) {
  el.style.setProperty('-webkit-mask-image', mask);
  el.style.setProperty('mask-image', mask);
}

/**
 * How far it's read, as colour: the card fills with its colour in patches that grow until they
 * merge. A new amount (a book marked finished) grows in rather than jumping there. The mask changes
 * only when the amount or the card's size does, as each change repaints the card.
 */
function usePatches(id: string, progress: number, size: { w: number; h: number }) {
  const inkRef = useRef<HTMLDivElement>(null);
  const blots = useMemo(() => blotsFor(id), [id]);
  const fill = useMotionValue(progress);
  const shown = useRef('');

  useEffect(() => {
    if (fill.get() === progress) return;
    const run = animate(fill, progress, springs.smooth);
    return () => run.stop();
  }, [fill, progress]);

  useLayoutEffect(() => {
    const apply = () => {
      const el = inkRef.current;
      if (!el) return;
      const p = fill.get();
      let mask = 'none';
      if (p < 1) mask = maskFor(blots, radiiFor(blots, p, size.w, size.h));
      if (mask === shown.current) return;
      shown.current = mask;
      setMask(el, mask);
    };
    // The layer is new when the book is first started: its mask is set again.
    shown.current = '';
    apply();
    return fill.on('change', apply);
  }, [fill, blots, size.w, size.h, progress]);

  return inkRef;
}

/** The room its title has: the card's height less its other words, which the foot's margin gives back. */
function heightFor(title: HTMLElement): number {
  const foot = title.parentElement?.querySelector<HTMLElement>('.hero-foot');
  if (!foot) return 0;
  // The foot's margin is the face's spare height, and the title's negative margin sets its first line up.
  const outer = title.offsetHeight + parseFloat(getComputedStyle(title).marginTop);
  return outer + parseFloat(getComputedStyle(foot).marginTop);
}

/** How its title fits its card (titleFit.ts), measured in the card's own font and size. */
function measureFit(card: HTMLElement, title: string): Fit | null {
  const face = card.querySelector<HTMLElement>('.hero-face');
  const shown = face?.querySelector<HTMLElement>('.hero-title');
  if (!face || !shown) return null;
  const faceStyle = getComputedStyle(face);
  const room = face.clientWidth - parseFloat(faceStyle.paddingLeft) - parseFloat(faceStyle.paddingRight);
  const base = parseFloat(getComputedStyle(card).getPropertyValue('--hero-title'));
  if (!base) return null;
  // The card may be mid-animation, scaled: widths are read back at its own size.
  let scale = 1;
  if (card.offsetWidth > 0) scale = card.getBoundingClientRect().width / card.offsetWidth;
  const probe = document.createElement('span');
  probe.className = 't-title hero-probe';
  probe.style.fontSize = `${base}px`;
  face.appendChild(probe);
  let longest = 0;
  for (const piece of piecesOf(title)) {
    probe.textContent = piece;
    const width = probe.getBoundingClientRect().width / scale;
    if (width > longest) longest = width;
  }
  probe.remove();
  const { size, breaks } = titleSize(base, room, longest);
  const shownStyle = getComputedStyle(shown);
  const leading = parseFloat(shownStyle.lineHeight) / parseFloat(shownStyle.fontSize);
  return { size, breaks, lines: linesIn(heightFor(shown), size * leading) };
}

/**
 * Its title's size and lines, measured again as the card changes size and as fonts load, since a
 * word's width is the font's.
 */
function useTitleFit(cardRef: RefObject<HTMLDivElement | null>, title: string, size: { w: number; h: number }): Fit | null {
  const [fit, setFit] = useState<Fit | null>(null);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    let gone = false;
    const measure = () => {
      if (gone) return;
      const next = measureFit(card, title);
      setFit((was) => {
        if (sameFit(was, next)) return was;
        return next;
      });
    };
    measure();
    // Where there are no web fonts to wait for (tests), the one measure is all.
    const fonts: FontFaceSet | undefined = document.fonts;
    if (fonts) {
      fonts.ready.then(measure);
      fonts.addEventListener('loadingdone', measure);
    }
    return () => {
      gone = true;
      if (fonts) fonts.removeEventListener('loadingdone', measure);
    };
  }, [cardRef, title, size.w, size.h]);
  return fit;
}

/**
 * One of Recent's books or series: its cover at the left, on a card in its colour, and beside it
 * when it was read, its name, its author and how far. The card opens it; the corner's buttons (or
 * a right-click) edit it.
 */
export function Hero({ item, now, enter, manga, open, picked, layoutKey, onOpen, onEdit, onKeep }: Props) {
  const b = item.book;
  const [ref, size] = useSize<HTMLDivElement>();
  const moreRef = useRef<HTMLButtonElement>(null);
  useCover(ref, b);
  const [broken, setBroken] = useState(false);
  const cover = useCoverColour(b);
  const mark = useImportMark(b.id);
  const n = cardNames(b, item.author);
  const drawn = !b.coverUrl || broken;

  let eyebrow = when(b, now);
  // On two lines, the dot stays with the words before it.
  let foot = progressText(b).replace(' · ', '\u00a0· ');
  if (manga) {
    foot = chapterText(b);
  } else if (n.vol) {
    eyebrow = join(`Vol. ${n.vol}`, eyebrow);
  }
  let progress = b.progress;
  if (progress > 1) progress = 1;
  const inkRef = usePatches(b.id, progress, size);
  const title = firstWords(n.title);
  const fit = useTitleFit(ref, title, size);
  const started = progress > 0;

  let classes = 'hero tile-slot';
  if (picked) classes += ' is-picked';
  // Found by name alone, it's dashed to check, as the covers below are.
  if (mark.unsure) classes += ' is-unsure';

  const cardStyle: Record<string, string | number> = { '--tools': toolsOf(b, picked, !!onKeep && b.source === 'shelf') };
  let cardClass = 'hero-card';
  if (fit) {
    cardStyle['--title-fit'] = `${fit.size}px`;
    cardStyle['--title-lines'] = fit.lines;
    // Even at its smallest its longest word is wider than the line: that word breaks.
    if (fit.breaks) cardClass += ' title-breaks';
  }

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
        className={cardClass}
        style={cardStyle as CSSProperties}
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
            <img src={b.coverUrl} alt="" draggable={false} decoding="async" onError={coverErrorOr(() => setBroken(true))} />
          )}
        </span>
        <Face eyebrow={eyebrow} title={title} full={n.title} author={n.author} foot={foot} />
        {started && (
          <div ref={inkRef} className={enter ? 'hero-ink is-fading' : 'hero-ink'} aria-hidden="true">
            <Face eyebrow={eyebrow} title={title} full={n.title} author={n.author} foot={foot} />
          </div>
        )}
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
