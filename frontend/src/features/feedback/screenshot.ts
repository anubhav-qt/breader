import { bytesOf, pictureOf, sizeWithin, written } from './pictures';

/*
 * A picture of the part of the page on screen now, as it looks. Asking the browser for one would
 * show a prompt, and phones have none to ask, so the page draws itself: a copy of it, with its own
 * styles, fonts and pictures written in, becomes one SVG picture that a canvas then draws. A
 * picture asks no server for anything, so what isn't written into the copy isn't in it.
 */

const SVG = 'http://www.w3.org/2000/svg';
/** What stands in for a picture that's off the screen, or that its site won't let the page read. */
const EMPTY = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="${SVG}"/>`)}`;
/** How long a font or picture the browser no longer has at hand may take, in milliseconds. */
const PATIENCE = 2000;
/** How long the copy gets to take in its own fonts and pictures, in milliseconds. */
const SETTLE = 50;
/** Narrower than this, what a box keeps at its side is its border, not a scroll bar. */
const THINNEST_BAR = 6;
/** Letters no XML may hold, which a book can. */
// eslint-disable-next-line no-control-regex
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

interface Size {
  width: number;
  height: number;
}

interface Screen extends Size {
  /** Pixels in the picture for each one of the page's. */
  scale: number;
}

export async function takeScreenshot(): Promise<Blob> {
  const screen = screenNow();
  const svg = await copyOfPage(screen);
  return pictureOf(await drawn(svg, screen));
}

function screenNow(): Screen {
  const { clientWidth: width, clientHeight: height } = document.documentElement;
  const real = window.devicePixelRatio;
  const sharp = sizeWithin(width * real, height * real);
  return { width, height, scale: sharp.width / width };
}

/* ------------------------------------------------------------------ */
/* The copy */

/** The page as an SVG's text. All of it is read before the first wait, so it's one moment. */
async function copyOfPage(screen: Screen): Promise<string> {
  const page = document.documentElement;
  // In a document of its own, so the copy fetches nothing and runs nothing.
  const paper = document.implementation.createHTMLDocument('');
  const copy = paper.importNode(page, true);
  const real = [page, ...page.querySelectorAll<HTMLElement>('*')];
  const copies = [copy, ...copy.querySelectorAll<HTMLElement>('*')];

  const lit = litWords(page, copy);
  const waits: Promise<void>[] = [];
  real.forEach((el, i) => {
    dropOddNames(copies[i]);
    keepTyped(el, copies[i]);
    keepScroll(el, copies[i]);
    waits.push(keepPicture(el, copies[i], screen));
  });
  keepMoving(real, copies);
  keepStates(real, copies);
  lit.reverse().forEach(light);

  const style = paper.createElement('style');
  waits.push(pageStyles().then((text) => { style.textContent = text; }));
  await Promise.all(waits);

  copy.querySelectorAll('head, script, noscript').forEach((el) => el.remove());
  return asPicture(copy, style, screen);
}

function asPicture(copy: HTMLElement, style: HTMLElement, { width, height }: Screen): string {
  const svg = copy.ownerDocument.createElementNS(SVG, 'svg');
  const view = copy.ownerDocument.createElementNS(SVG, 'foreignObject');
  // The styles' :root is the SVG here, so it says what the page's own says: the theme and the like.
  for (const { name, value } of copy.attributes) svg.setAttribute(name, value);
  for (const box of [svg, view]) {
    box.setAttribute('width', String(width));
    box.setAttribute('height', String(height));
  }
  view.append(style, copy);
  svg.append(view);
  return new XMLSerializer().serializeToString(svg).replace(NOT_XML, '');
}

/** An attribute's name XML takes as it is. A book's tags may carry others, like epub:type, and one is enough to break the picture. */
const PLAIN_NAME = /^[a-z_][\w.-]*$/i;

function dropOddNames(copy: Element) {
  for (const { name, namespaceURI } of [...copy.attributes]) {
    if (!namespaceURI && !PLAIN_NAME.test(name)) copy.removeAttribute(name);
  }
}

/** What's typed or picked in a field, which a copy starts without. */
function keepTyped(el: Element, copy: Element) {
  if (el instanceof HTMLInputElement) {
    copy.setAttribute('value', el.value);
    copy.toggleAttribute('checked', el.checked);
  } else if (el instanceof HTMLTextAreaElement) {
    copy.textContent = el.value;
  } else if (el instanceof HTMLOptionElement) {
    copy.toggleAttribute('selected', el.selected);
  }
}

/**
 * How far a list or a page is scrolled. A picture runs no script to scroll it, but a box opens at
 * its snap point, so the copy gets one, right where it's scrolled to.
 */
function keepScroll(el: HTMLElement, copy: HTMLElement) {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return;
  // A bar that takes no room shows only while it's scrolled. A copy would always show it.
  const room = Math.max(el.offsetWidth - el.clientWidth, el.offsetHeight - el.clientHeight);
  if (el.scrollHeight > el.clientHeight && room < THINNEST_BAR) copy.style.scrollbarWidth = 'none';
  if (!el.scrollTop && !el.scrollLeft) return;

  const stop = copy.ownerDocument.createElement('i');
  stop.className = 'shot-stop';
  stop.style.cssText = `all: initial; position: absolute; width: 1px; height: 1px; left: ${el.scrollLeft}px; top: ${el.scrollTop}px`;
  copy.append(stop);
  copy.classList.add('shot-scrolled');
  if (getComputedStyle(el).position === 'static') copy.style.position = 'relative';
}

/** Where everything that moves or fades is just now: in the copy it would start again. */
function keepMoving(real: Element[], copies: HTMLElement[]) {
  for (const animation of document.getAnimations()) {
    const effect = animation.effect as KeyframeEffect | null;
    if (!effect?.target || effect.pseudoElement) continue;
    const copy = copies[real.indexOf(effect.target)];
    if (!copy) continue;
    const now = getComputedStyle(effect.target);
    for (const name of effect.getKeyframes().flatMap((frame) => Object.keys(frame))) {
      const property = name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
      copy.style.setProperty(property, now.getPropertyValue(property));
    }
  }
}

/** What's pointed at, pressed or typed in: the copy has no pointer and no keyboard. */
const STATES = ['hover', 'active', 'focus-visible', 'focus-within', 'focus'];

function keepStates(real: Element[], copies: HTMLElement[]) {
  for (const state of STATES) {
    for (const el of document.querySelectorAll(`:${state}`)) {
      copies[real.indexOf(el)].setAttribute(`data-shot-${state}`, '');
    }
  }
}

/* ------------------------------------------------------------------ */
/* Words lit with no tag of their own: read aloud, found or selected */

interface Lit {
  text: Text;
  from: number;
  to: number;
  /** Every light on them, the one that shows over the others last. */
  names: string[];
}

/** Every light on the page and the words it's on, the ones that show over others last. */
function rangesLit(): Array<[string, Range]> {
  const all: Array<[string, AbstractRange]> = [];
  const highlights = [...(CSS.highlights ?? [])].sort(([, a], [, b]) => a.priority - b.priority);
  for (const [name, ranges] of highlights) {
    ranges.forEach((range) => all.push([name, range]));
  }
  const selection = getSelection();
  if (selection?.rangeCount) all.push(['selection', selection.getRangeAt(0)]);

  return all.map(([name, { startContainer, startOffset, endContainer, endOffset }]) => {
    const range = document.createRange();
    range.setStart(startContainer, startOffset);
    range.setEnd(endContainer, endOffset);
    return [name, range];
  });
}

function textsIn(root: Node): Text[] {
  const texts: Text[] = [];
  const walk = root.ownerDocument!.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) texts.push(walk.currentNode as Text);
  return texts;
}

/** Each lit run of words, as the copy has them, in the page's order. No two of them overlap. */
function litWords(page: Element, copy: Element): Lit[] {
  const ranges = rangesLit();
  if (ranges.length === 0) return [];
  const copies = textsIn(copy);
  return textsIn(page).flatMap((text, i) => {
    const lights = ranges.filter(([, range]) => range.intersectsNode(text)).map(([name, range]) => ({
      name,
      from: range.startContainer === text ? range.startOffset : 0,
      to: range.endContainer === text ? range.endOffset : text.length,
    }));
    // Cut wherever a light starts or ends, so each run has the same lights all along it.
    const cuts = [...new Set(lights.flatMap(({ from, to }) => [from, to]))].sort((a, b) => a - b);
    const runs = cuts.slice(1).map((to, n) => {
      const from = cuts[n];
      const names = lights.filter((l) => l.from <= from && l.to >= to).map((l) => l.name);
      return { text: copies[i], from, to, names };
    });
    return runs.filter(({ names }) => names.length > 0);
  });
}

/** Gives lit words a tag for each light, which the copy's styles light instead. Called for the last ones first. */
function light({ text, from, to, names }: Lit) {
  const words = text.splitText(from);
  words.splitText(to - from);
  let lit: Node = words.cloneNode();
  for (const name of [...names].reverse()) {
    const tag = text.ownerDocument.createElement('span');
    tag.setAttribute('data-shot-lit', name);
    tag.append(lit);
    lit = tag;
  }
  words.replaceWith(lit);
}

/* ------------------------------------------------------------------ */
/* Pictures */

/** Writes a picture into the copy, or an empty box as big when it's off the screen or can't be read. */
async function keepPicture(el: Element, copy: HTMLElement, screen: Screen) {
  if (el instanceof HTMLImageElement) {
    for (const name of ['srcset', 'sizes', 'loading']) copy.removeAttribute(name);
    fillPicture(el, copy);
    if (isOnScreen(el, screen)) copy.setAttribute('src', (await drawnData(el, screen)) ?? EMPTY);
  } else if (el instanceof HTMLCanvasElement) {
    // With no script a canvas shows what's inside it, so its picture goes there.
    const inside = copy.ownerDocument.createElement('img');
    fillPicture(el, inside);
    copy.style.display = 'block';
    copy.replaceChildren(inside);
    if (isOnScreen(el, screen)) inside.setAttribute('src', (await drawnData(el, screen)) ?? EMPTY);
  } else if (el instanceof SVGImageElement) {
    copy.removeAttribute('xlink:href');
    copy.setAttribute('href', EMPTY);
    if (isOnScreen(el, screen)) copy.setAttribute('href', (await fetchedData(el.href.baseVal)) ?? EMPTY);
  } else if (el instanceof HTMLElement && el.style.backgroundImage.startsWith('url("')) {
    const address = el.style.backgroundImage.slice('url("'.length, -'")'.length);
    copy.style.backgroundImage = `url("${(await fetchedData(address)) ?? EMPTY}")`;
  }
}

/** Makes this img of the copy as big as the picture is on the page, whatever its file is, and empty. */
function fillPicture(el: Element, copy: HTMLElement) {
  const { width, height } = getComputedStyle(el);
  copy.style.width = width;
  copy.style.height = height;
  copy.setAttribute('src', EMPTY);
  // Safari draws an SVG before the pictures in it are ready, but for ones it's told to wait for.
  copy.setAttribute('decoding', 'sync');
}

function isOnScreen(el: Element, { width, height }: Screen): boolean {
  const box = el.getBoundingClientRect();
  return box.width > 0 && box.right > 0 && box.bottom > 0 && box.left < width && box.top < height;
}

/** What an img or canvas shows, no bigger than it is on the screen. */
async function drawnData(el: HTMLImageElement | HTMLCanvasElement, screen: Screen): Promise<string | null> {
  const isImage = el instanceof HTMLImageElement;
  const width = isImage ? el.naturalWidth : el.width;
  const height = isImage ? el.naturalHeight : el.height;
  if (!width || !height) return null;

  const box = el.getBoundingClientRect();
  const scale = Math.min(1, screen.scale * Math.max(box.width / width, box.height / height));
  const canvas = canvasOf(el, { width: Math.ceil(width * scale), height: Math.ceil(height * scale) });
  try {
    // Safari writes a PNG when asked for a WebP, which does as well.
    return await dataOf(await written(canvas, 'image/webp'));
  } catch {
    // From another site: a canvas may show it but not give it back.
    return isImage ? fetchedData(el.currentSrc) : null;
  }
}

/** A file as an address with all of it inside; null when it can't be had. */
async function fetchedData(address: string): Promise<string | null> {
  return dataOf(await fetched(address));
}

async function dataOf(file: Blob | null): Promise<string | null> {
  if (file === null) return null;
  return `data:${file.type};base64,${await bytesOf(file)}`;
}

async function fetched(address: string): Promise<Blob | null> {
  try {
    const answer = await fetch(address, { cache: 'force-cache', signal: AbortSignal.timeout(PATIENCE) });
    if (!answer.ok) return null;
    return await answer.blob();
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Styles */

const STILL = `
*, *::before, *::after { animation: none !important; transition: none !important; scroll-snap-align: none !important; }
.shot-scrolled { scroll-snap-type: both mandatory !important; scroll-padding: 0 !important; }
.shot-stop { scroll-snap-align: start !important; }
`;

/** Every style the page has now, as text the copy reads the way the page does. */
async function pageStyles(): Promise<string> {
  const sheets = [...document.styleSheets].filter(isOwn);
  const texts = await Promise.all([...fontRules(sheets), ...sheets.map(sheetText)]);
  return texts.join('\n') + STILL;
}

/** An extension may add a sheet of another site's, which a page may not read. */
function isOwn({ href }: CSSStyleSheet): boolean {
  return !href || new URL(href).origin === location.origin;
}

async function sheetText(sheet: CSSStyleSheet): Promise<string> {
  const text = await writtenText(sheet);
  return text
    .replace(/@font-face\s*\{[^}]*\}/g, '')
    // A picture has no pointer and may not know the theme, so the page answers for it.
    .replace(/@media([^{]+)\{/g, (_, asked: string) => (matchMedia(asked).matches ? '@media all {' : '@media not all {'))
    .replace(/:(hover|active|focus-visible|focus-within|focus)(?![\w-])/g, '[data-shot-$1]')
    .replace(/::highlight\(([\w-]+)\)/g, '[data-shot-lit="$1"]')
    .replace(/::selection/g, '[data-shot-lit="selection"]');
}

/**
 * A sheet as it was written. Not what the browser makes of it (cssText): Chrome drops the font
 * there from a rule that says `font: … var(--ui)` and then one part of it again.
 */
async function writtenText(sheet: CSSStyleSheet): Promise<string> {
  if (!sheet.href) return sheet.ownerNode!.textContent!;
  const file = await fetched(sheet.href);
  if (file) return file.text();
  return [...sheet.cssRules].map((rule) => rule.cssText).join('\n');
}

/**
 * Every font's rule, with its file in it where the page has drawn with it. The others stay, with
 * none: which fonts there are decides what stands in for letters none of them has.
 */
function fontRules(sheets: CSSStyleSheet[]): Array<Promise<string>> {
  const rules = sheets.flatMap((sheet) => [...sheet.cssRules]).filter((rule) => rule instanceof CSSFontFaceRule);
  // The sheets' fonts come first in document.fonts, in the sheets' order.
  const fonts = [...document.fonts];
  return rules.map(async (rule, i) => (fonts[i]?.status === 'loaded' ? withItsFile(rule) : rule.cssText));
}

async function withItsFile({ cssText, parentStyleSheet }: CSSFontFaceRule): Promise<string> {
  const address = /url\("?([^")]+)"?\)/.exec(cssText)?.[1];
  if (!address) return cssText;
  const file = await fetchedData(new URL(address, parentStyleSheet?.href ?? document.baseURI).href);
  if (file === null) return cssText;
  return cssText.replace(address, file);
}

/* ------------------------------------------------------------------ */
/* Drawing it */

async function drawn(svg: string, { width, height, scale }: Screen): Promise<HTMLCanvasElement> {
  const image = new Image();
  image.src = `data:image/svg+xml;base64,${await bytesOf(new Blob([svg]))}`;
  await image.decode();
  const size = { width: Math.round(width * scale), height: Math.round(height * scale) };

  // The first time only sets it going: its fonts, and in Safari the pictures behind its boxes, come in just after.
  canvasOf(image, size);
  await new Promise((done) => setTimeout(done, SETTLE));

  return (await byBitmap(image, size)) ?? canvasOf(image, size);
}

/**
 * Safari puts an SVG's shadows out of place on a canvas, but not when it comes as a bitmap. Chrome
 * puts them right without, and never gives a page back what came as one: null there.
 */
async function byBitmap(image: HTMLImageElement, size: Size): Promise<HTMLCanvasElement | null> {
  try {
    const bitmap = await createImageBitmap(image, { resizeWidth: size.width, resizeHeight: size.height });
    const canvas = canvasOf(bitmap, size);
    bitmap.close();
    canvas.getContext('2d')!.getImageData(0, 0, 1, 1);
    return canvas;
  } catch {
    return null;
  }
}

function canvasOf(picture: CanvasImageSource, { width, height }: Size): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.drawImage(picture, 0, 0, width, height);
  return canvas;
}
