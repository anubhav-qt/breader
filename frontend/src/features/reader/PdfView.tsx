import { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import type { RenderTask } from 'pdfjs-dist';
import { printOf } from '@breader/shared/ai';
import type { FlowBook, PdfBook, PdfPages, Position } from '../../books/types';
import { WORDS_PER_PDF_PAGE } from '../../books/pdf';
import { fromPage, pageAt, placeAt, wordsBefore } from '../../books/pdf/places';
import { glide } from '../../lib/glide';
import { BAR, footOf, type Loc, type Start, type TurnEvent, type ViewHandle } from './FlowView';
import { pad2 } from './chapters';
import { isQuiet } from './dom';
import { sentencesIn, toneColor, type Listen, type Sentence } from './narration';
import { findPictures, keepPictures, paperOf } from './pictures';
import { cropOf, GAPS, usualCrop, WHOLE } from './pdfCrop';
import { fitLayers, paintFound, paintLight, paintNumbers, type Frame, type Lit, type Numbered } from './pdfLight';
import { boxAt, pageWords, wordNear, wordsReady } from './pdfWords';
import { inOrder, lineAt, paragraphsIn, parseSection, printOfSection, sentenceOf, type Parsed } from './sections';
import { useNarrowPortrait, type Layout, type PdfLook } from './settings';
import { runTurn, swaps, type TurnStyle } from './turn';

interface Props {
  /** Its pages. */
  book: PdfBook;
  /** The same PDF as text, when it has words: places, chapters and what's read aloud are the text's, and light up on the page. */
  text?: FlowBook & { pdf: PdfPages };
  /** The language its words are in as it's known now, for where its sentences end. */
  lang?: () => string | undefined;
  layout: Layout;
  /** Whether pages are trimmed to their print (pdfCrop.ts), or drawn with the margins they have. */
  trim: boolean;
  /** This book's own look: a scan's print sharpened, and less white left at its edges (settings.ts PdfLook). */
  look?: PdfLook;
  start: Start;
  turnStyle: TurnStyle;
  onLocation: (l: Loc) => void;
  onWidth: (w: number) => void;
  onTurn?: (e: TurnEvent) => void;
  /** Each paragraph shows its number, for Immersive's choosing where to begin. */
  numbered?: boolean;
  /** The line of controls above the page is showing, over the top of a scrolled one. */
  head?: boolean;
}

/**
 * Draws a page to fit, trimmed to its print if `trim`, and its pictures onto `pics` so dark themes
 * don't invert them. Gives the part of the page drawn, or null when it's stopped before it's done.
 */
async function draw(book: PdfBook, index: number, canvas: HTMLCanvasElement, pics: HTMLCanvasElement, maxW: number, maxH: number, trim: boolean, alike: boolean, gap: number, stop: AbortSignal): Promise<Frame | null> {
  const page = await book.doc.getPage(index + 1);
  const base = page.getViewport({ scale: 1 });
  const crop = trim ? await cropOf(book, index, base.height / base.width, alike, gap) : WHOLE;
  if (stop.aborted) return null;
  const cw = base.width * (crop.x1 - crop.x0);
  const ch = base.height * (crop.y1 - crop.y0);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const scale = Math.min(maxW / cw, maxH / ch) * dpr;
  // Shifted so the trimmed part lands at the canvas's corner; the rest falls outside it.
  const vp = page.getViewport({ scale, offsetX: -crop.x0 * base.width * scale, offsetY: -crop.y0 * base.height * scale });
  canvas.width = Math.floor(cw * scale);
  canvas.height = Math.floor(ch * scale);
  // Most pages have no pictures: theirs takes no memory until there's one to keep (keepPictures).
  pics.width = 0;
  for (const c of [canvas, pics]) {
    c.style.width = `${Math.floor((cw * scale) / dpr)}px`;
    c.style.height = `${Math.floor((ch * scale) / dpr)}px`;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const pictures = findPictures(page, vp).catch(() => []);
  const task: RenderTask = page.render({ canvasContext: ctx, viewport: vp });
  stop.addEventListener('abort', () => task.cancel());
  try {
    await task.promise;
  } catch (e) {
    if (stop.aborted) return null;
    throw e;
  }
  const boxes = await pictures;
  // pdf.js keeps every page's drawing steps otherwise: a long book's fill a phone's memory.
  page.cleanup();
  if (stop.aborted) return null;
  keepPictures(boxes, canvas, pics);
  return { x: crop.x0 * base.width, y: crop.y0 * base.height, w: cw, h: ch };
}

/** A page drawn apart from the one on screen, to be shown at once. */
interface Drawn {
  page: number;
  /** The room it was drawn for, and how it's trimmed. */
  fit: string;
  canvas: HTMLCanvasElement;
  pics: HTMLCanvasElement;
  frame: Frame;
}

/** Moves a canvas's picture onto another, and lets go of its memory. */
function moveOnto(from: HTMLCanvasElement, to: HTMLCanvasElement) {
  to.width = from.width;
  to.height = from.height;
  to.style.width = from.style.width;
  to.style.height = from.style.height;
  if (!from.width) return;
  to.getContext('2d')?.drawImage(from, 0, 0);
  from.width = 0;
}

/** The longest a turn waits for its page to be drawn. */
const LONGEST_WAIT_MS = 900;

/** What lies over a drawn page to light its words (pdfLight.ts). */
const Over = memo(function Over() {
  return (
    <>
      <svg className="pdf-over pdf-paper" aria-hidden="true"><path className="is-paper" fillRule="evenodd" /></svg>
      <svg className="pdf-over pdf-ink" aria-hidden="true">
        <path className="is-sentence" />
        <path className="is-said" />
        <path className="is-found" />
      </svg>
      <svg className="pdf-over" aria-hidden="true">
        <path className="is-found" />
        <g className="is-numbers" />
      </svg>
    </>
  );
});

/** A page's text, as one paragraph: for a PDF whose words can't be told apart as text (books/pdf.ts). */
async function textOn(book: PdfBook, page: number): Promise<string> {
  const content = await (await book.doc.getPage(page + 1)).getTextContent();
  let text = '';
  for (const it of content.items) if ('str' in it) text += it.str + (it.hasEOL ? '\n' : '');
  // Words broken across lines join up again.
  return text.replace(/-\n(?=\p{Ll})/gu, '').replace(/\s+/g, ' ');
}

/** A page's text as sentences to read aloud. */
async function sentencesOn(book: PdfBook, page: number, lang?: string): Promise<Sentence[]> {
  const text = await textOn(book, page);
  return sentencesIn(text, 0, lang).map(([start, end]) => ({ section: page, block: 0, start, end, text: text.slice(start, end) }));
}

/** Where on the pages the book opens: a page, and the place on it when that's known. */
function openingAt(book: PdfBook, text: Props['text'], start: Start): Here {
  if (!text) {
    const page = start.kind === 'pos' ? start.pos.section : Math.floor(start.value * book.pages);
    return { page: Math.max(0, Math.min(book.pages - 1, page)) };
  }
  const { places } = text.pdf;
  let pos = placeAt(places, start.kind === 'pos' ? 0 : start.value);
  let isBegun = wordsBefore(places, pos) > 0;
  if (start.kind === 'pos') {
    pos = start.pos;
    isBegun = pos.section > 0 || pos.block > 0 || pos.offset > 0;
  }
  // A book just begun opens at its cover, which has no words to be a place.
  if (!isBegun) return { page: 0 };
  return { page: pageAt(places, pos), pos };
}

/** The page on screen, and the place on it the reader was taken to; the page's top when there's none. */
interface Here {
  page: number;
  pos?: Position;
}

export const PdfView = forwardRef<ViewHandle, Props>(function PdfView({ book, text, lang, layout, trim, look, start, turnStyle, onLocation, onWidth, onTurn, numbered = false, head = true }, ref) {
  const total = book.pages;
  const [here, setHere] = useState(() => openingAt(book, text, start));
  const { page } = here;
  const [size, setSize] = useState({ w: 0, h: 0 });
  /** In pages, the room a page has: between the lines of controls, less the gutters (reader.css). */
  const [box, setBox] = useState({ w: 0, h: 0 });
  const pageRef = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(1.3);
  const narrowPortrait = useNarrowPortrait();
  const gap = GAPS[look?.gap ?? 0] ?? GAPS[0];
  const sharp = !!look?.sharp;
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const picsRef = useRef<HTMLCanvasElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const onLocationRef = useRef(onLocation);
  onLocationRef.current = onLocation;

  useLayoutEffect(() => {
    const el = rootRef.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, [layout]);

  // The shape pages are laid out in before they're drawn: the first page's, trimmed as the book's usually are.
  useEffect(() => {
    let gone = false;
    void book.doc.getPage(1).then(async (p) => {
      const v = p.getViewport({ scale: 1 });
      const c = trim ? await usualCrop(book, v.height / v.width, gap) : WHOLE;
      if (!gone) setRatio((v.height * (c.y1 - c.y0)) / (v.width * (c.x1 - c.x0)));
    });
    return () => { gone = true; };
  }, [book, trim, gap]);

  // A phone's width is too little to give any away: pages go nearly edge to edge on narrow screens.
  // Narrow and held up, the page goes nearly edge to edge; elsewhere there's room for a margin.
  const gutter = narrowPortrait ? 10 : 48;
  const pageW = layout === 'pages' ? Math.min(box.w, box.h / ratio) : Math.min(860, size.w - 2 * gutter);
  useEffect(() => { if (pageW > 0) onWidth(pageW); }, [onWidth, pageW]);

  /** The place the page on screen is at: where the reader was taken, or its first words. */
  const placeHere = (): Position => {
    if (here.pos) return here.pos;
    return fromPage(text!.pdf.places, { section: page, block: 0, offset: 0 });
  };
  /** The chapter parsed last: one is asked for again and again as it's read. */
  const parsed = useRef<{ i: number; section: Parsed } | null>(null);
  const chapter = (i: number): Parsed | null => {
    if (parsed.current?.i === i) return parsed.current.section;
    const section = text ? parseSection(text, i) : null;
    if (section) parsed.current = { i, section };
    return section;
  };

  useEffect(() => {
    if (text) {
      const { places } = text.pdf;
      const pos = placeHere();
      const words = wordsBefore(places, pos);
      const next = text.sections[pos.section + 1] ? wordsBefore(places, { section: pos.section + 1, block: 0, offset: 0 }) : text.words;
      const atEnd = page >= total - 1;
      onLocationRef.current({
        ...pos,
        progress: atEnd ? 1 : Math.min(0.999, words / Math.max(1, text.words)),
        sectionWordsLeft: Math.max(0, next - words),
        bookWordsLeft: atEnd ? 0 : Math.max(0, text.words - words),
        line: lineAt(chapter(pos.section)?.blocks ?? [], pos.block, pos.offset) || `Page ${page + 1} of ${total}`,
        page,
        pages: total,
        screen: text.words / total,
      });
      return;
    }
    onLocationRef.current({
      section: page,
      block: 0,
      offset: 0,
      progress: page >= total - 1 ? 1 : page / total,
      sectionWordsLeft: WORDS_PER_PDF_PAGE,
      bookWordsLeft: (total - page - 1) * WORDS_PER_PDF_PAGE,
      line: `Page ${page + 1} of ${total}`,
      page,
      pages: total,
      screen: WORDS_PER_PDF_PAGE,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [here, total, text]);

  /* Lighting words on the page */

  const lit = useRef<Lit | null>(null);
  const found = useRef<Sentence | null>(null);
  /** The part of each page that's drawn now, by page. */
  const frames = useRef(new Map<number, Frame>());
  const numbers = useRef<Numbered[]>([]);
  /** The element a page is drawn in. */
  const slotOf = (i: number) => rootRef.current?.querySelector<HTMLElement>(`[data-i="${i}"]`) ?? null;

  /** Lights what's lit on a drawn page, reading its words first when they aren't yet. */
  const paint = (i: number) => {
    const slot = slotOf(i);
    const frame = frames.current.get(i);
    if (!text || !slot || !frame) return;
    const words = wordsReady(text.pdf, i);
    paintLight(slot, frame, words, lit.current);
    paintFound(slot, words, found.current);
    paintNumbers(slot, frame, words, numbers.current);
    if (!words) void pageWords(text.pdf, i).then(() => paintRef.current(i), () => {});
  };
  const paintRef = useRef(paint);
  paintRef.current = paint;
  const paintAll = () => {
    for (const i of frames.current.keys()) paint(i);
  };
  /** Moves the light alone, as each word is said. */
  const relight = () => {
    for (const [i, frame] of frames.current) {
      const slot = slotOf(i);
      if (text && slot) paintLight(slot, frame, wordsReady(text.pdf, i), lit.current);
    }
  };

  /** A page has been drawn: what lies over it is fitted to it. */
  const drewPage = (i: number, frame: Frame) => {
    const slot = slotOf(i);
    const canvas = slot?.querySelector('canvas');
    if (!slot || !canvas) return;
    frames.current.set(i, frame);
    slot.style.setProperty('--paper', paperOf(canvas));
    fitLayers(slot, frame, canvas.style.width, canvas.style.height);
    paintRef.current(i);
    if (text && wanted.current) void pageWords(text.pdf, i).then(() => arriveRef.current(), () => {});
  };

  useEffect(() => {
    numbers.current = [];
    if (numbered && text) {
      const { section } = placeHere();
      const list = paragraphsIn(section, chapter(section)?.blocks ?? [], lang?.());
      numbers.current = list.map(({ n, s }) => ({ section, block: s.block, start: s.start, label: pad2(n) }));
    }
    paintAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [numbered, here]);

  /* One page at a time */

  /** How pages are drawn now: one drawn for another window or trim isn't shown. */
  const fit = `${box.w} ${box.h} ${trim} ${gap}`;
  const drawApart = async (i: number, stop: AbortSignal): Promise<Drawn | null> => {
    const canvas = document.createElement('canvas');
    const pics = document.createElement('canvas');
    const frame = await draw(book, i, canvas, pics, box.w, box.h, trim, false, gap, stop);
    return frame && { page: i, fit, canvas, pics, frame };
  };
  /** The page being turned to, drawn before the turn starts: nothing can be drawn while one goes on. */
  const ahead = useRef<Drawn | null>(null);

  // Paged: draw the current page to fit the window.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const pics = picsRef.current;
    if (layout !== 'pages' || !box.w || !box.h || !canvas || !pics) return;
    const show = (drawn: Drawn) => {
      moveOnto(drawn.canvas, canvas);
      moveOnto(drawn.pics, pics);
      drewPage(page, drawn.frame);
    };
    frames.current.clear();
    const ready = ahead.current;
    ahead.current = null;
    if (ready?.page === page && ready.fit === fit) {
      show(ready);
      return;
    }
    // Nothing of the page before stays while this one is drawn, on it or lit.
    canvas.width = 0;
    pics.width = 0;
    paintLight(pageRef.current!, { x: 0, y: 0, w: 0, h: 0 }, null, null);
    paintNumbers(pageRef.current!, { x: 0, y: 0, w: 0, h: 0 }, null, []);
    const stop = new AbortController();
    void drawApart(page, stop.signal).then((drawn) => {
      if (drawn && !stop.signal.aborted) show(drawn);
    });
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, page, layout, fit]);

  // Scroll: draw pages as they come near the viewport, and let go of those left far behind: a page
  // drawn takes 15 MB, and a phone has room for a few.
  useEffect(() => {
    const root = scrollRef.current;
    // One page at a time keeps its own: the book's shape may come in after its page is drawn.
    if (layout !== 'scroll' || !root) return;
    frames.current.clear();
    if (pageW <= 0) return;
    /** The pages near, each with what stops its drawing. */
    const near = new Map<number, AbortController>();
    const come = (slot: Element, i: number) => {
      const [canvas, pics] = Array.from(slot.querySelectorAll('canvas'));
      const stop = new AbortController();
      near.set(i, stop);
      // Fitted to its slot, so a page of another shape can't spill into the next.
      void draw(book, i, canvas, pics, pageW, pageW * ratio, trim, true, gap, stop.signal).then((frame) => {
        if (frame) drewPage(i, frame);
      });
    };
    const go = (slot: Element, i: number) => {
      near.get(i)?.abort();
      near.delete(i);
      frames.current.delete(i);
      for (const canvas of Array.from(slot.querySelectorAll('canvas'))) canvas.width = 0;
    };
    const io = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const i = Number((target as HTMLElement).dataset.i);
        if (isIntersecting && !near.has(i)) come(target, i);
        if (!isIntersecting && near.has(i)) go(target, i);
      }
    }, { root, rootMargin: '800px 0px' });
    root.querySelectorAll('.pdf-slot').forEach((el) => io.observe(el));
    const slot = root.querySelector<HTMLElement>(`.pdf-slot[data-i="${page}"]`);
    if (slot) root.scrollTop = slot.offsetTop - 40;
    wanted.current = here.pos ?? null;
    return () => { io.disconnect(); near.forEach((stop) => stop.abort()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, layout, pageW, ratio, trim, gap]);

  /** A place to be scrolled to, once its page is drawn and its words are known. Dropped at the reader's own touch. */
  const wanted = useRef<Position | null>(null);
  /** On the way to a place: what goes by isn't where the reader is. */
  const bound = useRef(false);
  /** How far down the pages the last place gone to is. */
  const arrivedAt = useRef<number | null>(null);
  const letGo = () => { wanted.current = null; };

  /** Once the pages rest, the reader's place is the first words on screen. */
  const resting = useRef(0);
  const rest = () => {
    window.clearTimeout(resting.current);
    if (!text) return;
    resting.current = window.setTimeout(() => {
      const root = scrollRef.current;
      if (!root || bound.current || wanted.current || root.scrollTop === arrivedAt.current) return;
      arrivedAt.current = root.scrollTop;
      void firstWordsRef.current().then((pos) => {
        if (scrollRef.current?.scrollTop === arrivedAt.current) setHere({ page: pageAt(text.pdf.places, pos), pos });
      }, () => {});
    }, 200);
  };
  useEffect(() => () => window.clearTimeout(resting.current), []);

  const onScroll = () => {
    rest();
    // On the way to a place, the pages gone by aren't the reader's.
    if (bound.current || wanted.current) return;
    const root = scrollRef.current!;
    const top = root.scrollTop + 60;
    const slots = root.querySelectorAll<HTMLElement>('.pdf-slot');
    for (const s of Array.from(slots)) {
      if (s.offsetTop + s.offsetHeight > top) {
        const i = Number(s.dataset.i);
        if (i !== page) setHere({ page: i });
        break;
      }
    }
  };

  /** The page a turn is on its way to, and what stops its drawing. */
  const going = useRef<{ page: number; stop: AbortController } | null>(null);
  const dropTurn = () => {
    going.current?.stop.abort();
    going.current = null;
  };
  useEffect(() => dropTurn, []);
  /** The page on screen, or the one last asked for: turns pressed faster than pages draw each count. */
  const headed = useRef(page);
  useLayoutEffect(() => { headed.current = page; }, [page]);
  const inBook = (i: number) => Math.max(0, Math.min(total - 1, i));

  /** To the page after, or before. */
  const step = (dir: 1 | -1) => {
    const p = inBook(headed.current + dir);
    const turning = going.current;
    if (!turning || p === page || p === turning.page) {
      goTo(p);
      return;
    }
    // Pressed again before the page had drawn: on at once, with no turn to wait for.
    dropTurn();
    headed.current = p;
    setHere({ page: p });
  };

  /** To a page, and a place on it when it's one the reader was taken to. */
  const goTo = (i: number, pos?: Position) => {
    const p = inBook(i);
    headed.current = p;
    if (p === going.current?.page) return;
    if (p === page) {
      dropTurn();
      if (pos) setHere({ page, pos });
      if (pos && layout === 'scroll') scrollTo(p, pos);
      return;
    }
    if (layout === 'scroll') {
      setHere({ page: p, pos });
      scrollTo(p, pos);
      return;
    }
    const dir = p > page ? 1 : -1;
    const el = rootRef.current?.querySelector('.pdf-page');
    if (el) onTurn?.({ dir, chapter: Math.abs(p - page) > 1, rect: el.getBoundingClientRect() });
    if (!swaps(turnStyle)) { setHere({ page: p, pos }); return; }
    void turnTo(p, dir, pos);
  };

  /** Turns to a page once it's drawn, or has taken too long to be. */
  const turnTo = async (p: number, dir: 1 | -1, pos?: Position) => {
    dropTurn();
    const mine = { page: p, stop: new AbortController() };
    going.current = mine;
    const slow = new Promise<null>((done) => { window.setTimeout(() => done(null), LONGEST_WAIT_MS); });
    const drawn = await Promise.race([drawApart(p, mine.stop.signal).catch(() => null), slow]);
    if (going.current !== mine) return;
    runTurn(turnStyle, dir, Math.abs(p - page) > 1 ? 'chapter' : 'page', () => {
      if (going.current !== mine) return;
      dropTurn();
      ahead.current = drawn;
      flushSync(() => setHere({ page: p, pos }));
    }, canvasRef.current?.getBoundingClientRect());
  };

  /* Reading the text on the page */

  const pageOf = (s: Sentence, at: number) => pageAt(text!.pdf.places, { section: s.section, block: s.block, offset: s.start + at });

  /** The page scrolling itself after the voice isn't the reader going somewhere else (FlowView's steer). */
  const steering = useRef(0);
  const steer = (by: number) => {
    const mine = ++steering.current;
    bound.current = false;
    glide(scrollRef.current!, by, () => { if (steering.current === mine) steering.current = 0; });
  };

  /** Where a character is on screen, on a scrolled page that's drawn. */
  const rectOf = (s: Sentence, at: number): DOMRect | null => {
    const i = pageOf(s, at);
    const words = wordsReady(text!.pdf, i);
    const frame = frames.current.get(i);
    const canvas = slotOf(i)?.querySelector('canvas');
    if (!words || !frame || !canvas) return null;
    const box = boxAt(words, s.section, s.block, s.start + at);
    if (!box) return null;
    const drawnAt = canvas.getBoundingClientRect();
    const scale = drawnAt.width / frame.w;
    return new DOMRect(drawnAt.left + (box.x0 - frame.x) * scale, drawnAt.top + (box.y0 - frame.y) * scale, (box.x1 - box.x0) * scale, (box.y1 - box.y0) * scale);
  };

  /** How far to scroll to bring a place under the line of controls; null until its page is drawn and its words known. */
  const wayTo = (pos: Position): number | null => {
    const rect = rectOf({ section: pos.section, block: pos.block, start: pos.offset, end: pos.offset, text: '' }, 0);
    if (!rect) return null;
    return rect.top - scrollRef.current!.getBoundingClientRect().top - BAR - 12;
  };

  /** Scrolled: to a page's top, or to the words of a place on it, once they're known. */
  const scrollTo = (i: number, pos?: Position) => {
    const root = scrollRef.current;
    const slot = slotOf(i);
    if (!root || !slot) return;
    const by = text && pos ? wayTo(pos) : null;
    wanted.current = null;
    if (text && pos && by === null) wanted.current = pos;
    bound.current = true;
    const mine = ++steering.current;
    glide(root, by ?? slot.offsetTop - 40 - root.scrollTop, () => {
      if (steering.current !== mine) return;
      steering.current = 0;
      bound.current = false;
      arrivedAt.current = root.scrollTop;
      arrive();
    });
  };

  /** The place wanted, now that its words are drawn: it's gone to at once. */
  const arrive = () => {
    if (!wanted.current || bound.current || layout !== 'scroll' || !scrollRef.current) return;
    const by = wayTo(wanted.current);
    if (by === null) {
      // Its page is there and has no such words: there's nothing to wait for.
      const i = pageAt(text!.pdf.places, wanted.current);
      if (frames.current.has(i) && wordsReady(text!.pdf, i)) wanted.current = null;
      return;
    }
    wanted.current = null;
    scrollRef.current.scrollTop += by;
    arrivedAt.current = scrollRef.current.scrollTop;
  };
  const arriveRef = useRef(arrive);
  arriveRef.current = arrive;

  /** Where a character is against what's on screen: on it, a page or so on, or elsewhere. */
  const whereIs = (s: Sentence, at: number): 'here' | 'next' | 'away' => {
    const i = pageOf(s, at);
    if (layout !== 'scroll') {
      if (i === page) return 'here';
      return i === page + 1 ? 'next' : 'away';
    }
    const rect = rectOf(s, at);
    if (!rect) return i === page || i === page + 1 ? 'next' : 'away';
    const view = scrollRef.current!.getBoundingClientRect();
    if (rect.top >= view.top + (head ? BAR : 0) - 1 && rect.bottom <= view.bottom - footOf(scrollRef.current) - 8) return 'here';
    return rect.top > view.top - view.height && rect.top < view.bottom + view.height ? 'next' : 'away';
  };

  /** The place reading starts from: on a scrolled page, the first words not yet gone under the controls. */
  const firstWords = async (): Promise<Position> => {
    if (layout !== 'scroll') return placeHere();
    const top = scrollRef.current!.getBoundingClientRect().top + (head ? BAR : 8);
    for (const i of [page, page + 1]) {
      if (i >= total) break;
      const { words } = await pageWords(text!.pdf, i);
      const first = words.find((w) => {
        const rect = rectOf({ section: w.section, block: w.block, start: w.start, end: w.end, text: '' }, 0);
        return !!rect && rect.top >= top - 2;
      });
      if (first) return { section: first.section, block: first.block, offset: first.start };
    }
    return placeHere();
  };
  const firstWordsRef = useRef(firstWords);
  firstWordsRef.current = firstWords;

  const textListen: Listen = {
    at: () => placeHere().section,
    from: async () => {
      const { section, block, offset } = await firstWords();
      return inOrder(section, chapter(section)?.blocks ?? [], [], { block, offset, lang: lang?.() });
    },
    show: (s, at, centre) => {
      lit.current = { section: s.section, block: s.block, start: s.start, end: s.end, at, color: toneColor() };
      relight();
      const where = whereIs(s, at);
      if (where === 'away') return false;
      if (layout !== 'scroll') {
        if (where === 'next') goTo(page + 1);
        return true;
      }
      if (steering.current) return true;
      const rect = rectOf(s, at);
      const view = scrollRef.current!.getBoundingClientRect();
      if (!rect) {
        const slot = slotOf(pageOf(s, at));
        if (slot) steer(slot.offsetTop - 40 - scrollRef.current!.scrollTop);
      } else if (where === 'next' || (centre && at === 0)) {
        const by = rect.top - view.top - (centre ? view.height * 0.38 : BAR + 12);
        if (Math.abs(by) > (centre ? view.height * 0.12 : 0)) steer(by);
      }
      return true;
    },
    onScreen: (s, at) => !!steering.current || whereIs(s, at) === 'here',
    clear: () => {
      lit.current = null;
      relight();
    },
    section: async (i, notes) => {
      const section = parseSection(text!, i);
      if (!section) return null;
      return inOrder(i, section.blocks, [], { notes, lang: lang?.() });
    },
    print: async (i) => printOfSection(text!, i),
    reach: (s, at) => goTo(pageOf(s, at), { section: s.section, block: s.block, offset: s.start + at }),
    paragraphs: () => {
      const { section } = placeHere();
      return paragraphsIn(section, chapter(section)?.blocks ?? [], lang?.());
    },
    pick: (x, y) => {
      const canvas = document.elementsFromPoint(x, y).find((el) => el instanceof HTMLCanvasElement && rootRef.current?.contains(el));
      const i = Number(canvas?.closest<HTMLElement>('[data-i]')?.dataset.i);
      const frame = frames.current.get(i);
      const words = wordsReady(text!.pdf, i);
      if (!canvas || !frame || !words) return null;
      const drawnAt = canvas.getBoundingClientRect();
      const scale = frame.w / drawnAt.width;
      const word = wordNear(words, frame.x + (x - drawnAt.left) * scale, frame.y + (y - drawnAt.top) * scale);
      const el = word && chapter(word.section)?.blocks[word.block];
      if (!word || !el || isQuiet(el)) return null;
      return sentenceOf(word.section, word.block, el, word.at, lang?.());
    },
    flash: (s) => {
      found.current = s;
      paintAll();
      const root = rootRef.current;
      root?.classList.remove('is-found');
      window.setTimeout(() => { if (found.current === s) root?.classList.add('is-found'); }, 1600);
      window.setTimeout(() => {
        if (found.current !== s) return;
        found.current = null;
        root?.classList.remove('is-found');
        paintRef.current(pageOf(s, 0));
      }, 2500);
    },
  };

  /** With no text to go by, a page is read aloud at a time, and nothing lights up. */
  const pageListen: Listen = {
    at: () => page,
    from: () => sentencesOn(book, page, lang?.()),
    show: (sn) => sn.section === page,
    onScreen: (sn) => sn.section === page,
    clear: () => {},
    section: async (i) => (i >= 0 && i < total ? sentencesOn(book, i, lang?.()) : null),
    print: async (i) => (i >= 0 && i < total ? printOf([await textOn(book, i)]) : null),
    reach: (sn) => goTo(sn.section),
  };

  useImperativeHandle(ref, () => ({
    goTo: (i, anchor) => {
      if (!text) { goTo(i); return; }
      // Its id says which of the chapter's blocks it is (books/pdf/book.ts).
      const block = Number(/-p(\d+)$/.exec(anchor ?? '')?.[1] ?? 0);
      const pos = { section: i, block, offset: 0 };
      goTo(pageAt(text.pdf.places, pos), pos);
    },
    goToFraction: (f) => {
      const share = Math.max(0, Math.min(0.999, f));
      if (!text) { goTo(Math.floor(share * total)); return; }
      const pos = placeAt(text.pdf.places, share);
      goTo(pageAt(text.pdf.places, pos), pos);
    },
    turn: (dir) => {
      if (layout === 'scroll') {
        // Less what the lines of controls cover, so no part of a page goes by unseen under them.
        const r = scrollRef.current!;
        letGo();
        glide(r, dir * Math.max(80, r.clientHeight - BAR - footOf(r) - 80));
      } else step(dir);
    },
    listen: text ? textListen : pageListen,
  }));

  return (
    <div ref={rootRef} className={`pdfv is-${layout}${sharp ? ' is-sharp' : ''}`} style={{ '--vw': `${Math.max(0, pageW)}px`, '--pg-x': `${gutter}px` } as CSSProperties}>
      {layout === 'pages' ? (
        <>
          <div ref={pageRef} className="pdf-page" data-i={page}><canvas ref={canvasRef} /><canvas ref={picsRef} className="pdf-pics" />{text && <Over />}</div>
          <div className="fv-folio">{`${page + 1} of ${total}`}</div>
          <button type="button" tabIndex={-1} className="fv-zone is-prev" aria-label="Previous page" onClick={() => step(-1)}><span>‹</span></button>
          <button type="button" tabIndex={-1} className="fv-zone is-next" aria-label="Next page" onClick={() => step(1)}><span>›</span></button>
        </>
      ) : (
        <div ref={scrollRef} className="pdf-scroll" onScroll={onScroll} onWheel={letGo} onTouchStart={letGo} onPointerDown={letGo}>
          {Array.from({ length: total }, (_, i) => (
            <div key={i} className="pdf-slot" data-i={i} style={{ width: pageW, height: pageW * ratio }}>
              <canvas />
              <canvas className="pdf-pics" />
              {text && <Over />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
});
