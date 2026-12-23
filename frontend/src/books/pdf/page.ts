import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { withDrawnDots, withoutLineNumbers } from './margins';
import { asWritten, isAsDrawn } from './hindi';
import { mirrorLetters, rightwardTurned, runsLeftward } from './mirror';

/*
 * A PDF page's words, each with its place. The page's own drawing steps are followed letter by
 * letter, as a printer would, because pdf.js's ready-made text loses what's needed here: it runs
 * words together where a tight line has only a thin gap between them ("theWorldTrade Center"), and
 * says neither where each word sits nor which are bold or raised.
 *
 * Everything is in points from the page's top left with its words upright: a page whose words are
 * printed sideways is turned first (`turn`, and `asPrinted` to go back).
 */

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Word {
  text: string;
  x0: number;
  x1: number;
  /** Where its letters stand. */
  y: number;
  /** How big its letters are. */
  size: number;
  bold: boolean;
  italic: boolean;
  /** In a font whose letters are all as wide, as code is set. */
  mono: boolean;
  /** In a font made for formulas. */
  math: boolean;
  /** Nothing between it and the word before: a raised mark, or letters in another style. */
  glued: boolean;
}

export interface PageRead {
  /** As its words stand upright: a table set sideways has them the other way round from the page's own. */
  width: number;
  height: number;
  /** Quarter turns its words were turned back by, to stand upright. */
  turn: number;
  /** Its words run right to left, so everything here is as in a mirror: read left to right, it's in order. */
  mirrored: boolean;
  /** In the order the file has them. */
  words: Word[];
  pictures: Box[];
  /** Lines and shapes drawn on the page: table rules, chart bars. */
  shapes: Box[];
  /** Its words are unseen, over a picture of the page: a scan's, as a program read them. */
  scanned: boolean;
  /** Letters with no known meaning, as a share of all: a font that hides what it says. */
  unknown: number;
}

type Matrix = number[];

/** What pdf.js says of a font. */
interface Font {
  name?: string;
  bold?: boolean;
  black?: boolean;
  italic?: boolean;
  isMonospace?: boolean;
  fontMatrix?: number[];
  vertical?: boolean;
}

/** Letters drawn joined ("ﬁ"), in a script's joined shapes, or as a part of Chinese letters ("⼈"), as the letters they stand for. */
const JOINED = /[\ufb00-\ufdff\ufe70-\ufeff\u2e80-\u2fdf]/;
/** Codes no letter has, from a font that doesn't say what its letters are. A page of HTML can't hold them. */
// eslint-disable-next-line no-control-regex
const BROKEN = /[\u0000-\u0008\u000e-\u001f]/g;
/** What's shown for a letter nobody knows, and a font's own private letters. */
const UNKNOWN = /[\ue000-\uf8ff\ufffd]/;
/** What two of Arabic's vowel marks drawn as one sign stand on when they're named: a space or a bare line. */
const UNDER_MARKS = /^[ \u0640](?=\p{M}+$)/u;
/** Signs right after a Hindi letter that no one writes there: some old fonts name the letters they join so. */
const MISNAMED = /(?<=\p{Script=Devanagari})[\dA-Za-z<>=@&^\\`]/gu;

function plainText(text: string): string {
  const known = text.replace(BROKEN, '\ufffd');
  return JOINED.test(known) ? known.normalize('NFKC').replace(UNDER_MARKS, '') : known;
}

/** A letter as pdf.js draws it. */
interface DrawnGlyph {
  unicode: string;
  width: number;
  /** Its code is 32, whatever it shows: word spacing is added after it. */
  isSpace: boolean;
}

export interface Letter {
  text: string;
  x: number;
  y: number;
  width: number;
  size: number;
  font: Font;
  /** Drawn unseen, as a scan's words are under its picture. */
  hidden: boolean;
  /** A space drawn as a letter. */
  space: boolean;
  /** Quarter turns from upright. */
  turn: number;
}

/** pdf.js's numbers for the drawing steps followed here (its OPS). */
const STEP = {
  save: 10, restore: 11, transform: 12, clip: 29, eoClip: 30, beginText: 31,
  charSpacing: 33, wordSpacing: 34, hScale: 35, leading: 36, font: 37, renderMode: 38, rise: 39,
  moveText: 40, leadingMoveText: 41, textMatrix: 42, nextLine: 43, showText: 44,
  formBegin: 74, formEnd: 75, groupBegin: 76, groupEnd: 77, annotationBegin: 80, annotationEnd: 81,
  maskImage: 83, image: 85, inlineImage: 86, imageRepeat: 88, path: 91,
};

/** Steps that put something on the page, or start a part of it. */
const DRAWS = new Set([
  STEP.save, STEP.beginText, STEP.showText, STEP.path, STEP.formBegin, STEP.groupBegin, STEP.annotationBegin,
  STEP.image, STEP.inlineImage, STEP.maskImage, STEP.imageRepeat,
]);

const INVISIBLE = 3;
/** A gap between two letters this wide, in letter sizes, parts two words. */
const WORD_GAP = 0.06;
/** After a stop, before a capital, a thinner gap does, and after a sentence's end the thinnest. */
const STOP_GAP = 0.035;
const END_GAP = 0.012;
/** What closes a word stands a little off it in some fonts, and is part of it all the same: "barber’s". */
const CLOSING_GAP = 0.15;
/** Signs that hang from where they're drawn in fonts made for formulas, not stand on it. */
const HANGING = /^[√∑∏∫]/;
/** Smaller pictures are bullets and flourishes. */
const SMALLEST_PICTURE = 24;

const times = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];

/** The box around a rectangle in the space `m` maps from. */
function boxOf(m: Matrix, x0: number, y0: number, x1: number, y1: number): Box {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
    xs.push(m[0] * x + m[2] * y + m[4]);
    ys.push(m[1] * x + m[3] * y + m[5]);
  }
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

const overlapOf = (a: Box, b: Box): Box => ({
  x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1),
});

/* Following the drawing steps */

interface Pen {
  matrix: Matrix;
  clip: Box;
  font: Font | null;
  size: number;
  charSpacing: number;
  wordSpacing: number;
  hScale: number;
  leading: number;
  rise: number;
  hidden: boolean;
}

interface Drawn {
  letters: Letter[];
  pictures: Box[];
  shapes: Box[];
}

/** How many numbers each step of a path takes, by pdf.js's number for it: move, line, three curves, close. */
const PATH_NUMBERS: Record<number, number> = { 13: 2, 14: 2, 15: 6, 16: 4, 17: 4, 18: 0 };
const RECTANGLE = 19;

/** The box around a path, null for an empty one. pdf.js's own leaves its curves out: a circle would be a dot. */
function boundsOf(steps: number[], numbers: number[]): Box | null {
  const box: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const take = (x: number, y: number) => {
    box.x0 = Math.min(box.x0, x);
    box.y0 = Math.min(box.y0, y);
    box.x1 = Math.max(box.x1, x);
    box.y1 = Math.max(box.y1, y);
  };
  let at = 0;
  for (const step of steps) {
    if (step === RECTANGLE) {
      const [x, y, width, height] = numbers.slice(at, at + 4);
      take(x, y);
      take(x + width, y + height);
      at += 4;
      continue;
    }
    const end = at + (PATH_NUMBERS[step] ?? 0);
    for (; at < end; at += 2) take(numbers[at], numbers[at + 1]);
  }
  return Number.isFinite(box.x0) && Number.isFinite(box.x1) ? box : null;
}

const quarterTurns = (m: Matrix) => (Math.round(Math.atan2(m[1], m[0]) / (Math.PI / 2)) + 4) % 4;

interface Steps {
  fnArray: number[];
  argsArray: unknown[];
}

function follow(steps: Steps, view: Matrix, whole: Box, fonts: Map<string, Font>): Drawn {
  const letters: Letter[] = [];
  const pictures: Box[] = [];
  const shapes: Box[] = [];
  let pen: Pen = { matrix: view, clip: whole, font: null, size: 0, charSpacing: 0, wordSpacing: 0, hScale: 1, leading: 0, rise: 0, hidden: false };
  const saved: Pen[] = [];
  let text: Matrix = [1, 0, 0, 1, 0, 0];
  // Where the next letter goes, and where its line began.
  let x = 0;
  let y = 0;
  let lineX = 0;
  let lineY = 0;
  let path: Box | null = null;
  let annotations = 0;
  /** A place was set and nothing is drawn there yet. */
  let placed = false;

  const push = () => {
    saved.push(pen);
    pen = { ...pen };
  };
  const pop = () => {
    pen = saved.pop() ?? pen;
  };
  const moveTo = (dx: number, dy: number) => {
    lineX += dx;
    lineY += dy;
    x = lineX;
    y = lineY;
  };
  const addPicture = (m: Matrix) => {
    const box = overlapOf(boxOf(m, 0, 0, 1, 1), pen.clip);
    if (box.x1 - box.x0 >= SMALLEST_PICTURE && box.y1 - box.y0 >= SMALLEST_PICTURE) pictures.push(box);
  };
  const show = (glyphs: Array<DrawnGlyph | number>) => {
    if (!pen.font) return;
    const unit = pen.font.fontMatrix?.[0] ?? 0.001;
    const base = times(pen.matrix, text);
    const across = Math.hypot(base[0], base[1]);
    const size = Math.abs(pen.size) * Math.hypot(base[2], base[3]);
    const turn = quarterTurns(pen.size < 0 ? base.map((n) => -n) : base);
    for (const glyph of glyphs) {
      if (typeof glyph === 'number') {
        x -= (glyph * pen.size * pen.hScale) / 1000;
        continue;
      }
      const width = glyph.width * unit * pen.size;
      const at = y + pen.rise;
      letters.push({
        text: plainText(glyph.unicode),
        x: base[0] * x + base[2] * at + base[4],
        y: base[1] * x + base[3] * at + base[5],
        width: Math.abs(width * pen.hScale) * across,
        size,
        font: pen.font,
        hidden: pen.hidden,
        // Not `isSpace`: that's code 32, which a font of a few letters may give to any of them.
        space: !glyph.unicode.trim(),
        turn,
      });
      const spacing = pen.charSpacing + (glyph.isSpace ? pen.wordSpacing : 0);
      x += (width + spacing) * pen.hScale;
    }
  };

  steps.fnArray.forEach((step, i) => {
    const a = steps.argsArray[i] as never[];
    if (DRAWS.has(step)) placed = false;
    switch (step) {
      case STEP.save: push(); break;
      case STEP.restore:
        // A picture left out as the file was opened (openForWords, ../pdf.ts): only its place is set, and nothing drawn.
        if (placed && !annotations) addPicture(pen.matrix);
        placed = false;
        pop();
        break;
      case STEP.transform:
        pen.matrix = times(pen.matrix, a);
        placed = true;
        break;
      case STEP.groupBegin: {
        push();
        const { matrix } = a[0] as { matrix?: Matrix };
        if (matrix) pen.matrix = times(pen.matrix, matrix);
        break;
      }
      case STEP.formBegin: {
        push();
        const [matrix, bounds] = a as unknown as [Matrix | null, number[] | null];
        if (matrix) pen.matrix = times(pen.matrix, matrix);
        if (bounds) pen.clip = overlapOf(pen.clip, boxOf(pen.matrix, bounds[0], bounds[1], bounds[2], bounds[3]));
        break;
      }
      case STEP.groupEnd:
      case STEP.formEnd: pop(); break;
      case STEP.beginText:
        text = [1, 0, 0, 1, 0, 0];
        x = y = lineX = lineY = 0;
        break;
      case STEP.charSpacing: pen.charSpacing = a[0]; break;
      case STEP.wordSpacing: pen.wordSpacing = a[0]; break;
      case STEP.hScale: pen.hScale = a[0] / 100; break;
      case STEP.leading: pen.leading = -a[0]; break;
      case STEP.font:
        pen.font = fonts.get(a[0]) ?? null;
        pen.size = a[1];
        break;
      case STEP.renderMode: pen.hidden = a[0] === INVISIBLE; break;
      case STEP.rise: pen.rise = a[0]; break;
      case STEP.moveText: moveTo(a[0], a[1]); break;
      case STEP.leadingMoveText:
        pen.leading = a[1];
        moveTo(a[0], a[1]);
        break;
      case STEP.textMatrix:
        text = [...a];
        x = y = lineX = lineY = 0;
        break;
      case STEP.nextLine: moveTo(0, pen.leading); break;
      case STEP.showText: if (!annotations) show(a[0]); break;
      case STEP.annotationBegin: annotations++; break;
      case STEP.annotationEnd: annotations--; break;
      case STEP.path: {
        const bounds = boundsOf(a[0], a[1]);
        path = null;
        if (!bounds) break;
        path = overlapOf(boxOf(pen.matrix, bounds.x0, bounds.y0, bounds.x1, bounds.y1), pen.clip);
        const next = steps.fnArray[i + 1];
        if (next !== STEP.clip && next !== STEP.eoClip && path.x1 >= path.x0 && path.y1 >= path.y0) shapes.push(path);
        break;
      }
      case STEP.clip:
      case STEP.eoClip: if (path) pen.clip = overlapOf(pen.clip, path); break;
      case STEP.image:
      case STEP.inlineImage:
      case STEP.maskImage: if (!annotations) addPicture(pen.matrix); break;
      case STEP.imageRepeat: {
        const [, scaleX, scaleY, places] = a as unknown as [unknown, number, number, number[]];
        for (let n = 0; n + 1 < places.length; n += 2) addPicture(times(pen.matrix, [scaleX, 0, 0, scaleY, places[n], places[n + 1]]));
        break;
      }
    }
  });
  return { letters, pictures, shapes };
}

/* Letters to words */

/** A point on a page, turned back so that its words stand upright. `width` and `height` are the page's own. */
function uprightPoint(x: number, y: number, turn: number, width: number, height: number): [number, number] {
  if (turn === 1) return [y, width - x];
  if (turn === 2) return [width - x, height - y];
  if (turn === 3) return [height - y, x];
  return [x, y];
}

const cornersOf = (box: Box, place: (x: number, y: number) => [number, number]): Box => {
  const [ax, ay] = place(box.x0, box.y0);
  const [bx, by] = place(box.x1, box.y1);
  return { x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) };
};

const flipped = (box: Box, width: number): Box => ({ ...box, x0: width - box.x1, x1: width - box.x0 });

/** A box among a page's words, on the page turned upright but not mirrored. */
export const asUpright = (box: Box, page: Pick<PageRead, 'mirrored' | 'width'>): Box => (page.mirrored ? flipped(box, page.width) : box);

/** A box among a page's words, where the page as printed has it. */
export function asPrinted(box: Box, page: Pick<PageRead, 'turn' | 'mirrored' | 'width' | 'height'>): Box {
  const back = (4 - page.turn) % 4;
  return cornersOf(asUpright(box, page), (x, y) => uprightPoint(x, y, back, page.width, page.height));
}

/** The way most letters are turned: a stamp up the page's side is left out, a page on its side isn't. */
function mainTurn(letters: Letter[]): number {
  const counts = [0, 0, 0, 0];
  for (const letter of letters) counts[letter.turn]++;
  return counts.indexOf(Math.max(...counts));
}

/** The letters a reader can see, those turned as most are. A page whose words are all unseen is a scan: those are its words. */
function readable(letters: Letter[], page: Box): { letters: Letter[]; turn: number; scanned: boolean } {
  const inside = letters.filter((l) => l.x > page.x0 - l.size && l.x < page.x1 && l.y > page.y0 && l.y < page.y1 + l.size && l.size > 0.5);
  const seen = inside.filter((l) => !l.hidden);
  const mostSeen = seen.length > inside.length / 2;
  const kept = mostSeen ? seen : inside;
  const turn = mainTurn(kept);
  const turned = kept.filter((l) => l.turn === turn).map((l) => {
    const [x, y] = uprightPoint(l.x, l.y, turn, page.x1, page.y1);
    return { ...l, x, y };
  });
  return { letters: turned, turn, scanned: !mostSeen && kept.length > 0 };
}

const isBold = (font: Font) => !!font.bold || !!font.black || /bold|black|heavy|semibold|demi|medi(?:um)?$|-(?:bd|b)$/i.test(font.name ?? '');
const isItalic = (font: Font) => !!font.italic || /italic|oblique|slanted|-(?:it|i)$|ital$/i.test(font.name ?? '');
const isMono = (font: Font) => /courier|mono|consol|menlo|typewriter|\+?(?:sf)?tt\d|cmtt|inconsolata|code/i.test(font.name ?? '');
const isMath = (font: Font) => /cmmi|cmsy|cmex|cmbsy|msam|msbm|rsfs|math|symbol|mt-?extra|euclid|eufm/i.test(font.name ?? '');

const EPSILON = 0.001;
const STOP = /[.!?:;,”"')\]]$/;
const SENTENCE_END = /\p{Ll}[.!?]["”’)]*$/u;
const CAPITAL = /^[“"‘'([]?\p{Lu}/u;
const CLOSES = /^[’'”,.;:!?)\]]/;
const ENDS_IN_LETTER = /[\p{L}\p{N}]$/u;

/** Letters that follow on from each other along a line, before they're cut into words. */
interface Stretch {
  letters: Letter[];
}

/** Whether a letter goes on along the line the one before it is on. */
function follows(letter: Letter, before: Letter): boolean {
  const size = Math.max(letter.size, before.size);
  if (Math.abs(letter.y - before.y) > size * 0.6) return false;
  const gap = letter.x - (before.x + before.width);
  return gap > -size * 0.6 && gap < size * 4;
}

function stretchesOf(letters: Letter[]): Stretch[] {
  const out: Stretch[] = [];
  let before: Letter | null = null;
  for (const letter of letters) {
    if (!before || !follows(letter, before)) out.push({ letters: [] });
    out[out.length - 1].letters.push(letter);
    before = letter;
  }
  return out;
}

const sameStyle = (a: Letter, b: Letter) => {
  if (a.font !== b.font && (isBold(a.font) !== isBold(b.font) || isItalic(a.font) !== isItalic(b.font) || isMono(a.font) !== isMono(b.font))) return false;
  if (Math.abs(a.size - b.size) > Math.max(a.size, b.size) * 0.12) return false;
  return Math.abs(a.y - b.y) <= Math.max(a.size, b.size) * 0.12;
};

/** Dots that lead across a line, from a chapter's name to its page, are this many or more: fewer are a pause, "us.... We're". */
export const FEWEST_LEADERS = 6;

/** Which of a stretch's letters are dots that lead across the line, by their places. */
function leadersAmong(letters: Letter[]): Set<number> {
  const leaders = new Set<number>();
  let from = 0;
  for (let i = 0; i <= letters.length; i++) {
    if (letters[i]?.text === '.') continue;
    if (i - from >= FEWEST_LEADERS) for (let k = from; k < i; k++) leaders.add(k);
    from = i + 1;
  }
  return leaders;
}

const ONE_CAPITAL = /^\p{Lu}$/u;

/** Small capitals ("THE" with a bigger T) as big as the capital before them, so a word isn't cut where they start. */
function evenCapitals(letters: Letter[]): Letter[] {
  let big: Letter | null = null;
  return letters.map((letter) => {
    if (!ONE_CAPITAL.test(letter.text)) return letter;
    const share = big ? letter.size / big.size : 0;
    const small = big && share > 0.6 && share < 0.92 && Math.abs(letter.y - big.y) < big.size * 0.05;
    if (small) return { ...letter, size: big!.size };
    big = letter;
    return letter;
  });
}

/** The gap a stretch's letters have between them: none, but where they're set wide apart ("C H A P T E R"). */
function usualGap(letters: Letter[]): number {
  const gaps: number[] = [];
  for (let i = 1; i < letters.length; i++) {
    if (letters[i].space || letters[i - 1].space) continue;
    gaps.push((letters[i].x - letters[i - 1].x - letters[i - 1].width) / letters[i - 1].size);
  }
  if (gaps.length < 4) return 0;
  // Nearly every gap is at least this wide, so it's no space between words.
  gaps.sort((a, b) => a - b);
  return Math.max(0, gaps[Math.floor(gaps.length / 5)]);
}

/** How wide a gap has to be to part a letter from the word before it. */
function neededGap(word: string, next: string): number {
  if (CLOSES.test(next) && ENDS_IN_LETTER.test(word)) return CLOSING_GAP;
  if (!CAPITAL.test(next)) return WORD_GAP;
  if (SENTENCE_END.test(word)) return END_GAP;
  if (STOP.test(word)) return STOP_GAP;
  return WORD_GAP;
}

const DRAWN_OVER = /^\p{M}+$/u;

/** A stretch's words. */
function wordsIn(stretch: Stretch): Word[] {
  const letters = evenCapitals(stretch.letters);
  const usual = usualGap(letters);
  const leaders = leadersAmong(letters);

  const words: Word[] = [];
  let word: Word | null = null;
  let last: Letter | null = null;
  let parted = true;
  letters.forEach((letter, i) => {
    if (leaders.has(i) !== leaders.has(i - 1)) parted = true;
    if (letter.space) {
      parted = true;
      return;
    }
    const { text } = letter;
    let styled = false;
    if (word && last) {
      // A dot over a letter is drawn back over it, and ends before the letter does.
      const end = DRAWN_OVER.test(last.text) ? word.x1 : last.x + last.width;
      const gap = (letter.x - end) / last.size - usual;
      if (gap > neededGap(word.text, text) + usual / 2 + EPSILON) parted = true;
      styled = !sameStyle(letter, last);
    }
    if (!word || parted || styled) {
      // A scan's unseen words are in whatever font the scanner's program had.
      const styles = !letter.hidden;
      word = {
        text: '', x0: letter.x, x1: letter.x, y: letter.y, size: letter.size,
        bold: styles && isBold(letter.font), italic: styles && isItalic(letter.font), mono: styles && isMono(letter.font),
        math: styles && isMath(letter.font),
        glued: words.length > 0 && !parted,
      };
      if (word.math && HANGING.test(text)) word.y += letter.size * 0.75;
      words.push(word);
    }
    word.text += text;
    word.x1 = Math.max(word.x1, letter.x + letter.width);
    last = letter;
    parted = false;
  });
  return words;
}

/** A space takes this share of a page's letters at least, and is thinner than this. */
const FEWEST_SPACES = 0.08;
const WIDEST_SPACE = 0.4;

/** A Mac's Korean font has a space with no name. On a page with no other, a thin letter nobody knows, over and over, is that. */
function withNamedSpaces(letters: Letter[]): Letter[] {
  if (letters.some((l) => l.space)) return letters;
  const isNameless = (l: Letter) => l.text === '\ufffd' && l.width < l.size * WIDEST_SPACE;
  if (letters.filter(isNameless).length < letters.length * FEWEST_SPACES) return letters;
  return letters.map((l) => (isNameless(l) ? { ...l, space: true } : l));
}

/** Words drawn twice, a hair apart, to look bold: once is enough. */
function onceEach(words: Word[]): Word[] {
  const seen = new Map<string, Word[]>();
  return words.filter((word) => {
    const same = seen.get(word.text) ?? [];
    const twice = same.some((s) => Math.abs(s.x0 - word.x0) < word.size * 0.2 && Math.abs(s.y - word.y) < word.size * 0.2);
    if (twice) return false;
    seen.set(word.text, [...same, word]);
    return true;
  });
}

/** A plot's points may be set as letters, thousands of them: "+", "•". One sign alone more often than this on a page is no word. */
const MOST_SIGNS = 400;
const SIGN = /^[^\p{L}\p{N}\s.·…_]$/u;

function withoutPoints(words: Word[]): Word[] {
  const counts = new Map<string, number>();
  for (const { text } of words) if (SIGN.test(text)) counts.set(text, (counts.get(text) ?? 0) + 1);
  return words.filter(({ text }) => (counts.get(text) ?? 0) <= MOST_SIGNS);
}

/** A page's fonts, by name. pdf.js may still be bringing them in as it gives the page's steps. */
async function fontsOf(page: PDFPageProxy, { fnArray, argsArray }: Steps): Promise<Map<string, Font>> {
  const names = new Set<string>();
  fnArray.forEach((step, i) => {
    if (step === STEP.font) names.add((argsArray[i] as [string])[0]);
  });
  const fonts = await Promise.all([...names].map((name) => new Promise<[string, Font]>((done) => {
    page.commonObjs.get(name, (font: Font) => done([name, font]));
  })));
  return new Map(fonts);
}

/** Reads a page: its words, pictures and shapes. */
export async function readPage(page: PDFPageProxy): Promise<PageRead> {
  const view = page.getViewport({ scale: 1 });
  const whole: Box = { x0: 0, y0: 0, x1: view.width, y1: view.height };
  const steps = await page.getOperatorList();
  const drawn = follow(steps, view.transform, whole, await fontsOf(page, steps));
  const { letters: seen, turn, scanned } = readable(drawn.letters, whole);
  const letters = withNamedSpaces(seen);
  const sideways = turn % 2 === 1;
  const width = sideways ? view.height : view.width;
  const height = sideways ? view.width : view.height;
  const mirrored = runsLeftward(letters);
  const placed = (box: Box) => asUpright(cornersOf(box, (x, y) => uprightPoint(x, y, turn, view.width, view.height)), { mirrored, width });
  let words: Word[];
  if (mirrored) words = stretchesOf(mirrorLetters(letters, width)).flatMap((stretch) => wordsIn({ letters: rightwardTurned(stretch.letters) }));
  else words = stretchesOf(letters).flatMap(wordsIn);
  if (isAsDrawn(words.map((w) => w.text))) words = words.map((w) => ({ ...w, text: asWritten(w.text) }));
  const shown = letters.filter((l) => !l.space);
  // Words down the page, as Japanese has them, aren't followed here.
  const nameless = shown.filter((l) => l.font.vertical || UNKNOWN.test(l.text)).length;
  const misnamed = words.reduce((n, w) => n + (w.text.match(MISNAMED)?.length ?? 0), 0);
  const shapes = drawn.shapes.map(placed);
  return {
    width, height, turn, mirrored,
    words: withDrawnDots(withoutLineNumbers(onceEach(withoutPoints(words))), shapes),
    pictures: drawn.pictures.map(placed),
    shapes,
    scanned,
    unknown: shown.length ? (nameless + misnamed) / shown.length : 0,
  };
}

/** What's needed of an open PDF, so it can be the app's pdf.js or the server's. */
export type PdfDoc = Pick<PDFDocumentProxy, 'numPages' | 'getPage'>;
