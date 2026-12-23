import { useCallback, useEffect, useRef, useState } from 'react';
import { record } from '../../data/sync';
import type { BookColor } from '../../data/colors';
import type { LoadedBook, MangaBook, PdfBook, PdfPages } from '../../books/types';
import { readLocal, writeLocal } from '../../lib/store';

export type Style = 'book' | 'modern';
export type ThemeName = 'auto' | 'day' | 'warm' | 'dusk' | 'night';
export type FontKey = 'dongle' | 'libron' | 'oxanium' | 'literata' | 'garamond' | 'atkinson';
export type Layout = 'pages' | 'scroll';
export type PdfMargins = 'trim' | 'full';
export type PdfAs = 'text' | 'pages';

/** How one PDF is drawn, for this book alone (Aa, under the book's own heading). */
export interface PdfLook {
  /** Shown as text, like any other book, or as the pages it was made with; left out, as whichever it reads best (pagesShown). */
  as?: PdfAs;
  /** Print darker and paper whiter: a scan's, where the paper is grey. */
  sharp?: boolean;
  /** The white left around the print when trimmed: an index into GAPS (pdfCrop.ts), usual, less or none. */
  gap?: 0 | 1 | 2;
}
/** How heavy the reading text is. */
export type Weight = 'light' | 'regular' | 'bold';
/** A manga can be read a panel at a time too, each fitted to the screen (MangaView.tsx). */
export type MangaLayout = Layout | 'panels';
/**
 * Whether a manga can be read a panel at a time: manga from Japan only, as the panel model learned
 * from (ai/panels), never a manhwa, manhua, comic or one of no known kind (origin null). A file, or
 * a series whose page couldn't be reached as it opened (origin left out), can.
 */
export function panelled(book: MangaBook): boolean {
  const origin = book.remote?.origin;
  if (origin === undefined) return true;
  return origin === 'manga';
}
/** A manhwa or manhua is a long strip, so it reads scrolled and has no other layout to pick. */
export function scrollOnly(book: MangaBook): boolean {
  const origin = book.remote?.origin;
  return origin === 'manhwa' || origin === 'manhua';
}
/** Which way a manga's pages turn: right to left as manga is read, or left to right as comics are. */
export type MangaDir = 'rtl' | 'ltr';

export interface StyleSettings {
  font: FontKey;
  size: number;
  lh: number;
  /** Text width in px (MEASURES), or 'auto': the narrowest margins on a narrow portrait screen, medium otherwise (measureOf). */
  measure: number | 'auto';
  layout: Layout;
  justify: boolean;
  weight: Weight;
}

export interface ReaderSettings {
  /** Pages read as Book and scroll as Modern: the layout picks it (styleFor). */
  style: Style;
  theme: ThemeName;
  book: StyleSettings;
  modern: StyleSettings;
  pdfLayout: Layout;
  /** PDF pages trimmed to their print (pdfCrop.ts), the default, or with the margins they were made with. */
  pdfMargins?: PdfMargins;
  /** Each PDF's own look, by its id (PdfLook). */
  pdfOwn?: Record<string, PdfLook>;
  mangaDir: MangaDir;
  /**
   * Each manga's own direction, and the layout picked for it, by its id: scrolled down a column of
   * pages, turned a page (or two, side by side) at a time, or read a panel at a time. `layout` on a
   * wide screen, `narrow` on a narrow one (NARROW); every manga scrolls on either until one's picked.
   */
  mangaOwn?: Record<string, { dir: MangaDir; layout?: MangaLayout; narrow?: MangaLayout }>;
  /** Manga scrolled on a wide screen: how wide the column of pages is (MANGA_WIDTHS). */
  mangaWidth?: number;
  /** Manga in pages on a wide screen: one at a time, or two side by side where they fit (the default). */
  mangaPages?: 1 | 2;
  /** 2 voices: the colour her lines light in, and his (book colours, data/colors.ts). */
  twoColors?: { F: BookColor; M: BookColor };
  /** Which of the changes below (loadSettings) these have been through. */
  v?: number;
}

/** Reading typefaces. New faces get added here as they arrive. */
export const FONTS: Array<{ key: FontKey; label: string; family: string; note?: string }> = [
  { key: 'dongle', label: 'Dongle', family: 'var(--read)', note: 'default' },
  { key: 'libron', label: 'Libron', family: 'var(--libron)' },
  { key: 'oxanium', label: 'Oxanium', family: 'var(--oxanium)' },
  { key: 'literata', label: 'Literata', family: 'var(--serif)' },
  { key: 'garamond', label: 'EB Garamond', family: 'var(--garamond)' },
  { key: 'atkinson', label: 'Atkinson Hyperlegible', family: 'var(--atkinson)' },
];

export const THEMES: Array<{ key: ThemeName; label: string }> = [
  { key: 'auto', label: 'Auto' },
  { key: 'day', label: 'Day' },
  { key: 'warm', label: 'Warm' },
  { key: 'dusk', label: 'Dusk' },
  { key: 'night', label: 'Night' },
];

export const WEIGHTS: Array<{ v: Weight; label: string }> = [
  { v: 'light', label: 'Light' },
  { v: 'regular', label: 'Regular' },
  { v: 'bold', label: 'Bold' },
];

/**
 * The font weights each typeface has loaded (styles/fonts.css) for the three choices, and the
 * heaviest it has. A face without a lighter one, or a bolder one, repeats a weight.
 */
const FACES: Record<FontKey, { light: number; regular: number; bold: number; heaviest: number }> = {
  dongle: { light: 300, regular: 400, bold: 700, heaviest: 700 },
  libron: { light: 400, regular: 400, bold: 700, heaviest: 700 },
  oxanium: { light: 300, regular: 400, bold: 600, heaviest: 700 },
  literata: { light: 400, regular: 400, bold: 700, heaviest: 700 },
  garamond: { light: 400, regular: 400, bold: 600, heaviest: 600 },
  atkinson: { light: 400, regular: 400, bold: 600, heaviest: 600 },
};

/** The weight of the reading text, and of what is bold in it: the next heavier face than the text's. */
export function weightsOf(font: FontKey, weight: Weight): { text: number; strong: number } {
  const face = FACES[font];
  const text = face[weight];
  const heavier = [face.regular, face.bold, face.heaviest].find((w) => w > text);
  return { text, strong: heavier ?? face.heaviest };
}

export const SIZE_MIN = 15;
export const SIZE_MAX = 32;
export const SPACING = [
  { v: 1.3, label: 'Tight spacing' },
  { v: 1.45, label: 'Normal spacing' },
  { v: 1.65, label: 'Loose spacing' },
];
export const MEASURES = [
  { v: 720, label: 'Narrow margins' },
  { v: 620, label: 'Medium margins' },
  { v: 540, label: 'Wide margins' },
];
/** The narrowest margins (the widest text), and medium: what 'auto' is on a phone held up, and elsewhere. */
export const MIN_MEASURE = MEASURES[0].v;
export const MEDIUM_MEASURE = MEASURES[1].v;

/** The text width a book is set to: as picked, or for the screen when it's on auto. */
export const measureOf = (s: StyleSettings, narrowPortrait: boolean): number =>
  s.measure === 'auto' ? (narrowPortrait ? MIN_MEASURE : MEDIUM_MEASURE) : s.measure;

/** Scrolled manga: the column of pages, narrow to wide. */
export const MANGA_WIDTHS = [
  { v: 640, label: 'Narrow' },
  { v: 860, label: 'Medium' },
  { v: 1200, label: 'Wide' },
];
export const MANGA_WIDTH = 860;

/**
 * Narrower than this, a manga opens scrolled, as a page turned at a time is small to read, and keeps
 * a layout for screens this narrow apart from the one it has on wider ones.
 */
export const NARROW = '(max-width: 899px)';
/** A narrow screen held up: a phone or a small tablet in portrait, where the margins go to the words. */
export const NARROW_PORTRAIT = '(max-width: 899px) and (orientation: portrait)';

/** Light pink and light blue on dark pages; their deeper shades on light ones. */
export const TWO_COLORS: { F: BookColor; M: BookColor } = { F: 'rose', M: 'sky' };

export const DEFAULTS: ReaderSettings = {
  style: 'book',
  theme: 'auto',
  book: { font: 'dongle', size: 22, lh: 1.45, measure: 'auto', layout: 'pages', justify: false, weight: 'regular' },
  modern: { font: 'dongle', size: 22, lh: 1.65, measure: 'auto', layout: 'scroll', justify: false, weight: 'regular' },
  pdfLayout: 'pages',
  mangaDir: 'ltr',
  v: 6,
};

/** How a PDF with words is shown: as it's picked for it (Aa), or as it reads best. */
export function pdfShownAs(pdf: PdfPages, look: PdfLook | undefined): PdfAs {
  if (look?.as) return look.as;
  if (pdf.plain) return 'text';
  return 'pages';
}

/** The pages a book is shown as: a PDF's, always for one without words. Null for one shown as text, and any other book. */
export function pagesShown(book: LoadedBook, look: PdfLook | undefined): PdfBook | null {
  if (book.kind === 'pdf') return book;
  if (book.kind !== 'flow' || !book.pdf) return null;
  if (pdfShownAs(book.pdf, look) === 'text') return null;
  return book.pdf;
}

/** The style a layout reads in: pages are a book's, scrolling is modern. */
export const styleFor = (layout: Layout): Style => (layout === 'pages' ? 'book' : 'modern');

const KEY = 'breader.reader.v1';

/** Settings changed on the way in, to keep and send on once the reader is open. */
let changedOnLoad: ReaderSettings | null = null;

export function loadSettings(): ReaderSettings {
  const saved = readLocal<Partial<ReaderSettings>>(KEY, {});
  const s = {
    ...DEFAULTS,
    ...saved,
    book: { ...DEFAULTS.book, ...saved.book },
    modern: { ...DEFAULTS.modern, ...saved.modern },
  };
  // 2: Justify was on by default for Book, so nearly everyone had it without choosing it. Off.
  if ((saved.v ?? 1) < 2) {
    s.book.justify = false;
    s.modern.justify = false;
    s.v = 2;
    if (saved.book || saved.modern) changedOnLoad = s;
  }
  // 3: No Style switch any more; the layout picks it. Book scrolling or Modern in pages becomes the
  // other style, with the type it was read in, so the page looks as it did.
  if ((saved.v ?? 1) < 3) {
    const was = s[s.style];
    const style = styleFor(was.layout);
    if (style !== s.style) s[style] = { ...was };
    s.style = style;
    s.book = { ...s.book, layout: 'pages' };
    s.modern = { ...s.modern, layout: 'scroll' };
    s.v = 3;
    if (saved.book || saved.modern || saved.style) changedOnLoad = s;
  }
  // 4: Every manga scrolls until a layout is picked for it, and a layout picked is that manga's
  // alone. Before, the last one picked was every new manga's too, and each kept the one it was
  // first opened in, so the layouts kept are let go; each keeps its direction.
  if ((saved.v ?? 1) < 4) {
    const old = s as ReaderSettings & { mangaLayout?: unknown; mangaNarrow?: unknown };
    delete old.mangaLayout;
    delete old.mangaNarrow;
    if (s.mangaOwn) s.mangaOwn = Object.fromEntries(Object.entries(s.mangaOwn).map(([id, own]) => [id, { dir: own.dir }]));
    s.v = 4;
    if (saved.v) changedOnLoad = s;
  }
  // 5: Margins are set for the screen by default: the narrowest on a phone held up, medium elsewhere.
  // Medium was the fixed default, so most saved margins are that, and were never picked: those go to
  // auto. A narrow or wide margin picked is kept.
  if ((saved.v ?? 1) < 5) {
    for (const k of ['book', 'modern'] as const) {
      if (s[k].measure === MEDIUM_MEASURE) s[k] = { ...s[k], measure: 'auto' };
    }
    s.v = 5;
    if (saved.v) changedOnLoad = s;
  }
  // 6: A new manga reads left to right by default. Right to left was the default, and was saved
  // with everything else, so it's let go; each manga keeps the direction it's read in.
  if ((saved.v ?? 1) < 6) {
    s.mangaDir = 'ltr';
    s.v = 6;
    if (saved.v) changedOnLoad = s;
  }
  return s;
}

type Change = (fn: (s: ReaderSettings) => ReaderSettings) => void;

/**
 * The settings of a book that only scrolls (its words run right to left, which pages can't lay out
 * yet), and how they're changed: Modern's, with the layout the reader picked for other books kept.
 */
export function onlyScrolling(settings: ReaderSettings, update: Change): [ReaderSettings, Change] {
  const change: Change = (fn) => update((s) => ({ ...fn({ ...s, style: 'modern' }), style: s.style }));
  return [{ ...settings, style: 'modern' }, change];
}

/** Reader settings follow the reader between browsers once the library syncs. */
export function useReaderSettings() {
  const [settings, setSettings] = useState<ReaderSettings>(loadSettings);
  useEffect(() => {
    const pulled = () => setSettings(loadSettings());
    // Changed in another tab: take them, so a change here doesn't write the old ones back.
    const elsewhere = (e: StorageEvent) => { if (e.key === KEY) pulled(); };
    window.addEventListener('breader:settings', pulled);
    window.addEventListener('storage', elsewhere);
    return () => {
      window.removeEventListener('breader:settings', pulled);
      window.removeEventListener('storage', elsewhere);
    };
  }, []);
  const changed = useRef(false);
  useEffect(() => {
    if (!changedOnLoad) return;
    writeLocal(KEY, changedOnLoad);
    record({ type: 'settings.put', prefs: changedOnLoad as unknown as Record<string, unknown> });
    changedOnLoad = null;
  }, [settings]);
  const update = useCallback((fn: (s: ReaderSettings) => ReaderSettings) => {
    changed.current = true;
    setSettings((s) => {
      const next = fn(s);
      writeLocal(KEY, next);
      return next;
    });
  }, []);
  // Only the reader's own changes are sent (not settings that just arrived from another browser),
  // and outside the state updater, which React may run twice.
  useEffect(() => {
    if (!changed.current) return;
    changed.current = false;
    record({ type: 'settings.put', prefs: settings as unknown as Record<string, unknown> });
  }, [settings]);
  return [settings, update] as const;
}

/** Reader settings kept by something other than the reader's controls (voice/sayas.ts). */
export const readSetting = (name: string): unknown => readLocal<Record<string, unknown>>(KEY, {})[name];

/** Changes one of those, here, in the reader's controls, in other tabs and on the reader's other browsers. */
export function writeSetting(name: string, value: unknown) {
  const next = { ...readLocal<Record<string, unknown>>(KEY, {}), [name]: value };
  writeLocal(KEY, next);
  window.dispatchEvent(new Event('breader:settings'));
  record({ type: 'settings.put', prefs: next });
}

export const fontFamily = (key: FontKey) => FONTS.find((f) => f.key === key)?.family ?? 'var(--read)';

/** Whether a media query matches, as the screen is resized or turned. */
function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(query);
    const changed = () => setOn(m.matches);
    m.addEventListener('change', changed);
    return () => m.removeEventListener('change', changed);
  }, [query]);
  return on;
}

/** Whether the screen is narrow (NARROW), as it's resized or turned. */
export function useNarrow(): boolean {
  return useMedia(NARROW);
}

/** Whether the screen is narrow and held up (NARROW_PORTRAIT): where the margins go to the words. */
export function useNarrowPortrait(): boolean {
  return useMedia(NARROW_PORTRAIT);
}

/** How a manga reads: `narrow`, the screen is, so it's in the layout picked for narrow screens. */
export interface MangaLook {
  layout: MangaLayout;
  dir: MangaDir;
  width: number;
  /** In pages, two side by side where the screen has room for them, or always one. */
  pages: 1 | 2;
  narrow: boolean;
}

/**
 * As picked for this manga on a screen this wide or narrow, or scrolled. One that can't be read in
 * `panels` (panelled) scrolls instead, and so does one that is `strip` (scrollOnly), whatever it saved.
 */
export function mangaLookOf(s: ReaderSettings, id: string, narrow: boolean, panels = true, strip = false): MangaLook {
  const own = s.mangaOwn?.[id];
  let layout = (narrow ? own?.narrow : own?.layout) ?? 'scroll';
  if (layout === 'panels' && !panels) layout = 'scroll';
  if (strip) layout = 'scroll';
  return { layout, dir: own?.dir ?? s.mangaDir, width: s.mangaWidth ?? MANGA_WIDTH, pages: s.mangaPages === 1 ? 1 : 2, narrow };
}

/**
 * A manga's own layout (on a screen as `narrow` as this, or not) and direction, changed by `patch`.
 * The layout is that manga's alone; the next new one starts in the direction picked.
 */
export function withMangaLook(s: ReaderSettings, id: string, patch: { layout?: MangaLayout; dir?: MangaDir }, narrow = false): ReaderSettings {
  const own = s.mangaOwn?.[id] ?? { dir: s.mangaDir };
  const next = { ...own, dir: patch.dir ?? own.dir };
  if (patch.layout && narrow) next.narrow = patch.layout;
  else if (patch.layout) next.layout = patch.layout;
  return {
    ...s,
    mangaDir: next.dir,
    mangaOwn: { ...s.mangaOwn, [id]: next },
  };
}
