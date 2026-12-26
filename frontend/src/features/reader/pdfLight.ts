import type { Box } from '../../books/pdf/page';
import { boxesOf, inkOf, type PageWords } from './pdfWords';

/*
 * Lights words on a PDF's drawn page. They're only ink in a picture, so shapes over them turn that
 * ink the book's colour and leave the paper as it is (reader.css, --r-pdf-ink); and in Immersive a
 * sheet of paper lies over the whole page, seen through, but for a hole where the lit sentence is.
 */

/** The part of a page that's drawn, in the page's points. */
export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What's lit: a sentence's characters in a block, and the first `at` of them as said. */
export interface Lit {
  section: number;
  block: number;
  start: number;
  end: number;
  at: number;
  color: string;
}

/** A number beside the paragraph that starts at a place. */
export interface Numbered {
  section: number;
  block: number;
  start: number;
  label: string;
}

const pathOf = (boxes: Box[]) => boxes.map((b) => `M${b.x0.toFixed(1)} ${b.y0.toFixed(1)}H${b.x1.toFixed(1)}V${b.y1.toFixed(1)}H${b.x0.toFixed(1)}Z`).join('');

const draw = (layers: Element, name: string, path: string) => layers.querySelectorAll(name).forEach((el) => el.setAttribute('d', path));

/** Fits the layers over the page drawn, `width` by `height` on screen. */
export function fitLayers(layers: Element, frame: Frame, width: string, height: string) {
  for (const svg of Array.from(layers.querySelectorAll<SVGSVGElement>('.pdf-over'))) {
    svg.setAttribute('viewBox', `${frame.x} ${frame.y} ${frame.w} ${frame.h}`);
    svg.style.width = width;
    svg.style.height = height;
  }
}

/** Lights what's lit of a page's words; nothing, on a page with none of them. */
export function paintLight(layers: Element, frame: Frame, words: PageWords | null, lit: Lit | null) {
  let sentence: Box[] = [];
  let said: Box[] = [];
  if (words && lit) {
    sentence = inkOf(words, lit.section, lit.block, lit.start, lit.end);
    said = inkOf(words, lit.section, lit.block, lit.start, lit.start + lit.at);
  }
  const whole: Box = { x0: frame.x, y0: frame.y, x1: frame.x + frame.w, y1: frame.y + frame.h };
  draw(layers, '.is-paper', pathOf([whole, ...sentence]));
  draw(layers, '.is-sentence', pathOf(sentence));
  draw(layers, '.is-said', pathOf(said));
  if (lit) layers.querySelector<SVGElement>('.pdf-ink')?.style.setProperty('--lit', lit.color);
}

/** Points at a match found in the book: its ink, and the paper behind it. */
export function paintFound(layers: Element, words: PageWords | null, found: Omit<Lit, 'at' | 'color'> | null) {
  let boxes: Box[] = [];
  if (words && found) boxes = boxesOf(words, found.section, found.block, found.start, found.end);
  draw(layers, '.is-found', pathOf(boxes));
}

/** A number's width and the space beside it, for each point of its size. */
const NUMBER_WIDTH = 1.6;
const NUMBER_SPACE = 0.7;
/** How far one may stand out past the page's edge, of the page's width: what a phone leaves beside it (PdfView's gutter). */
const PAST_EDGE = 0.024;

/** Where a paragraph's number goes: beside its first letter, in the margin its lines start at, and small enough to fit there. */
export function besideLine(first: Box, frame: Frame, mirrored: boolean): { x: number; y: number; size: number; anchor: 'start' | 'end' } {
  const left = frame.x - frame.w * PAST_EDGE;
  const right = frame.x + frame.w * (1 + PAST_EDGE);
  const room = mirrored ? right - first.x1 : first.x0 - left;
  const tall = first.y1 - first.y0;
  const size = Math.min(9, tall * 0.7, Math.max(4, room / (NUMBER_WIDTH + NUMBER_SPACE)));
  const y = first.y1 - tall * 0.27;
  if (mirrored) return { x: Math.min(right - size * NUMBER_WIDTH, first.x1 + size), y, size, anchor: 'start' };
  return { x: Math.max(left + size * NUMBER_WIDTH, first.x0 - size), y, size, anchor: 'end' };
}

/** Writes paragraphs' numbers in the margin beside their first lines. */
export function paintNumbers(layers: Element, frame: Frame, words: PageWords | null, numbers: Numbered[]) {
  const host = layers.querySelector('.is-numbers');
  if (!host) return;
  host.replaceChildren();
  if (!words) return;
  for (const { section, block, start, label } of numbers) {
    const [box] = boxesOf(words, section, block, start, start + 1);
    if (!box) continue;
    const { x, y, size, anchor } = besideLine(box, frame, words.read.mirrored);
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    text.setAttribute('x', String(x));
    text.setAttribute('y', String(y));
    text.setAttribute('font-size', String(size));
    text.setAttribute('text-anchor', anchor);
    text.textContent = label;
    host.append(text);
  }
}
