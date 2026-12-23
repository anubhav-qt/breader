import { letterCount, wordCount, type Column, type Line } from './lines';
import { edgesOf, isEnded, NEAR_INDENT, sameSize, type Edges, type Measures } from './measure';

/*
 * Lines put together as paragraphs, headings, notes and the rest, from how the book sets them: a
 * first line set in, a gap, a line that stops short though the next word would have fitted. One
 * that runs over a column's or a page's end goes on where the text does, past any figure between.
 */

export type Kind = 'text' | 'heading' | 'item' | 'quote' | 'code' | 'caption' | 'note' | 'figure';

/** A line, and the page it's on. */
export interface Placed {
  page: number;
  line: Line;
}

export interface Group {
  kind: Kind;
  lines: Placed[];
  /** Set in the middle of its column. */
  centred: boolean;
  /** The gap over it, in the book's usual gaps between lines; none at the top of a column. */
  above: number | null;
}

/** A gap this many times the usual one is between paragraphs. */
const WIDE_GAP = 1.35;
/** Letters this much bigger than the text's are a heading's. */
const BIGGER = 1.15;
/** Set in by this much, in letter sizes, a line starts further in than another. */
const SET_IN = 0.6;
/** No first line is set in further than this, in letter sizes: one that is stands in the middle by itself. */
const FURTHEST_IN = 6;

const LOWER = /^["“‘'«([]*\p{Ll}/u;
/** A word or a number broken over two lines: a plain hyphen, a soft one, or the one some fonts have. */
export const HYPHENED = /[\p{L}\d][-\u00ad\u2010]$/u;
/** The dot a list's item starts with: a symbol font's has a code of its own, which no other font can draw. */
export const BULLET = /^[•▪■□◦‣●○–—*·\ue000-\uf8ff-]\s/;
/** A line that starts an item of a list. */
export const LISTED = /^(?:[•▪■□◦‣●○–—*·\ue000-\uf8ff-]|\(?(?:\d{1,3}|[a-z]|[ivxl]{1,5})[.)])\s/iu;
/** A name's first letter, "R. Penhale", or a list's: "A. Bread". */
const INITIAL = /^(\p{Lu})\.\s+["“‘]?\p{Lu}/u;
/** A dash that starts an entry of a list, or a line of speech. */
const DASHED = /^[–—-]\s/;
/** What stands between two scenes: "* * *". */
export const ORNAMENT = /^[*•~—–⁂·#\s]+$/;
/** What starts an entry of a glossary: "syntax:". */
const TERM = /^[^\s:]+(?: [^\s:]+){0,5}:/;
const CAPTION = /^(?:fig(?:ure|\.)?|table|plate|chart|diagram|box|illustration|map|photo|abb(?:ildung|\.)|tab(?:elle|leau|la|ela|\.)|figura|gráfico|graphique|schéma|quadro)\s*(?:\d|[IVX]+\b)/i;
export const CHAPTER = /^(?:chapter|part|book|volume|section|prologue|epilogue|preface|foreword|introduction|afterword|appendix|acknowledge?ments|contents|chapitre|partie|livre|prologue|épilogue|kapitel|teil|buch|prolog|epilog|vorwort|nachwort|anhang|capítulo|parte|libro|livro|prólogo|epílogo|introducción|introdução)\b/iu;
/** What a note starts with: its number, with a stop or not, or a mark. */
const NOTE_START = /^(?:(\d{1,3})(?!\d)([.)]?)|[*†‡§¶∗]+)\s*\S/u;

/** Whether a line at a page's foot starts a note, after the one above it: the next number, written as that one is. */
function startsNote(line: Line, above: Line | undefined): boolean {
  const own = NOTE_START.exec(line.text);
  if (!own) return false;
  const before = above && NOTE_START.exec(above.text);
  if (!before || !own[1] || !before[1]) return true;
  const ahead = Number(own[1]) - Number(before[1]);
  return own[2] === before[2] && ahead > 0 && ahead < 4;
}

/** Whether a line names a picture or a table beside it, and isn't only a sentence that speaks of one. */
function isCaption(lines: Line[], i: number): boolean {
  const found = CAPTION.exec(lines[i].text);
  if (!found) return false;
  const after = lines[i].text.slice(found[0].length);
  return /^\s*:/.test(after) || !!lines[i - 1]?.figure || lines.slice(i + 1, i + 4).some((l) => l.figure);
}

/** Whether a short line right under a picture, or over one at the top of a column, is about it: "Rendering by Marco Crupi". */
function isBesideFigure(lines: Line[], i: number, right: number, usual: Measures): boolean {
  const line = lines[i];
  const next = lines[i + 1];
  if (line.bold || line.size >= usual.size * BIGGER || CHAPTER.test(line.text) || isCapitals(line.text)) return false;
  if (isEnded(line.text) || !STARTS_BIG.test(line.text) || wordCount(line.text) > 12) return false;
  if (lines[i - 1]?.figure) return !next || !!next.figure || stopsShort(line, next, right);
  return i === 0 && !!next?.figure && right - line.x1 > line.size * 3;
}

const lettersOnly = (text: string) => text.replace(/[^\p{L}]/gu, '');
const isCapitals = (text: string) => {
  const own = lettersOnly(text);
  return own.length >= 3 && own === own.toUpperCase() && own !== own.toLowerCase();
};

/* Big first letters */

/** Whether letters can't start a word of their own, as the "t was" after a big I can't. */
const REST_OF_WORD = /^(?:[^aeiouy\s\W]+(?!\p{L})|[lmn][^aeiouy\s\W]|ft|cc)/iu;

/** The line a chapter's first big letter starts, where it's drawn down over its first few lines. */
function startedBy(cap: Line, lines: Line[]): Line | null {
  if (!/^["“‘«]?\p{Lu}$/u.test(cap.text)) return null;
  const beside = lines.filter((l) => {
    if (l === cap || l.figure || cap.size < l.size * 1.8) return false;
    const near = l.x0 >= cap.x0 && l.x0 - cap.x1 < cap.size;
    return near && l.y > cap.y - cap.size && l.y <= cap.y + l.size / 2;
  });
  return beside.sort((a, b) => a.y - b.y)[0] ?? null;
}

/** Lines with each big first letter put on the line it starts, and the lines beside it as wide as the rest. */
function withoutDropCaps(lines: Line[]): Line[] {
  let out = lines;
  for (const cap of lines) {
    const first = startedBy(cap, lines);
    if (!first) continue;
    const alone = /[AI]$/.test(cap.text) && !REST_OF_WORD.test(first.text);
    const started: Line = {
      ...first, text: cap.text + (alone ? ' ' : '') + first.text, x0: cap.x0, lead: alone ? cap.lead : cap.lead + first.lead,
      runs: [...cap.runs, ...first.runs], capital: alone ? 'alone' : 'joined',
    };
    out = out.filter((l) => l !== cap).map((l) => {
      if (l === first) return started;
      // Those set in beside it as far as the first is, the last of them a little under its foot.
      const wrapped = !l.figure && l.y > first.y && l.y <= cap.y + l.size * 1.3 && Math.abs(l.x0 - first.x0) < l.size / 4;
      return wrapped ? { ...l, x0: cap.x0 } : l;
    });
  }
  return out;
}

/* Notes at a page's foot */

/** How many of a column's last lines are notes: small ones that start with a mark, or that go on from the page before. */
function notesFrom(lines: Line[], usual: Measures, goingOn: boolean): number {
  if (isContents(lines)) return lines.length;
  let start = lines.length;
  while (start > 0 && !lines[start - 1].figure && lines[start - 1].size < usual.size / 1.07) start--;
  // A page of nothing else is a chapter of notes, read as any other.
  if (start === 0 && lines.length > 3 && !goingOn) return lines.length;
  // From the first of them with a mark: small print over it is something else.
  for (let i = start; i < lines.length; i++) {
    if (NOTE_START.test(lines[i].text)) return i;
    if (goingOn && i === start) return i;
  }
  return lines.length;
}

/* Paragraphs */

/** Whether the next line's first word would have fitted on this line, so the break is meant. */
function stopsShort(line: Line, next: Line, right: number): boolean {
  const space = line.size / 4;
  return line.x1 + space + next.lead < right - line.size / 2;
}

const last = <T>(items: T[]): T => items[items.length - 1];

/** Whether a column is of entries whose lines after the first are set in, as a list of books is. */
function hangs(lines: Line[], { left, right }: Edges): boolean {
  let hanging = 0;
  let starting = 0;
  lines.forEach((line, i) => {
    const above = lines[i - 1];
    if (!above || above.figure || line.figure || !sameSize(above.size, line.size)) return;
    const setIn = line.x0 - left > line.size * SET_IN;
    if (!setIn || above.x0 - left > line.size * SET_IN) return;
    if (!stopsShort(above, line, right) && !isEnded(above.text)) hanging++;
    else starting++;
  });
  return hanging >= 2 && hanging > starting * 0.6;
}

/** Where the lines around one that's set in stop: a quote has edges of its own. */
function rightAround(lines: Line[], i: number, edges: Edges): number {
  const { x0, size } = lines[i];
  if (x0 - edges.left < size * SET_IN) return edges.right;
  const near = lines.slice(Math.max(0, i - 4), i + 5).filter((l) => !l.figure && Math.abs(l.x0 - x0) < size * SET_IN);
  if (near.length < 3) return edges.right;
  return Math.max(...near.map((l) => l.x1));
}

/** A contents page's line, which ends in its page. */
const ENTRY = /\S\s+(?:\d{1,4}|[ivxlc]{1,7})$/;

const isContents = (lines: Line[]) => {
  const entries = lines.filter((l) => ENTRY.test(l.text)).length;
  return entries >= 4 && entries > lines.length * 0.4;
};

/* Verse */

const STARTS_BIG = /^["“‘'«([]*\p{Lu}/u;
/** Lines that have to be broken where they're meant to be for them to be a poem's. */
const FEWEST_BREAKS = 2;

/** Of lines one under the other, those after a break that's meant: the next word would have fitted in this width. */
function afterShort(lines: Line[], width: number): Line[] {
  return lines.slice(1).filter((line, i) => stopsShort(lines[i], line, lines[i].x0 + width));
}

/** The lines of a column's poems, its addresses and the like: each starts big and stops before the edge, one after another. */
function versesIn(lines: Line[], { left, right }: Edges, usual: Measures): Set<Line> {
  const verses = new Set<Line>();
  let run: Line[] = [];
  const end = () => {
    // Against the widest of them: a quote's lines stop before the column's edge too, but at an edge of their own.
    const widest = Math.max(0, ...run.map((l) => l.x1 - l.x0));
    const broken = afterShort(run, widest).length;
    if (broken >= FEWEST_BREAKS && broken >= (run.length - 1) * 0.6) afterShort(run, right - left).forEach((line) => verses.add(line));
    run = [];
  };
  for (const line of lines) {
    const own = !line.figure && !line.bold && !line.mono && line.size < usual.size * BIGGER;
    if (!own || !STARTS_BIG.test(line.text) || LISTED.test(line.text)) end();
    else run.push(line);
  }
  end();
  return verses;
}

/** How a column is set. */
interface Setting {
  edges: Edges;
  /** Lines that each stand alone, as a poem's do. */
  verses: Set<Line>;
  /** Its entries' lines after the first are set in. */
  hanging: boolean;
  /** A list of chapters and their pages. */
  contents: boolean;
}

/** Whether there's more between two lines than the book leaves between a paragraph's own. */
const isWideGap = (line: Line, above: Line, usual: Measures) => (line.y - above.y) / line.size > usual.leading * WIDE_GAP;

/** Whether a line starts a paragraph, after the one above it in the same column. */
function starts(line: Line, above: Line, group: Line[], right: number, { edges, hanging, contents, verses }: Setting, usual: Measures): boolean {
  if (contents && ENTRY.test(above.text)) return true;
  // Back at the margin under a first line that's set in as the book's are: it goes on.
  const fromEdge = (l: Line) => (l.x0 - edges.left) / l.size;
  const underFirst = group.length === 1 && usual.indent > 0 && Math.abs(fromEdge(above) - usual.indent) < NEAR_INDENT && fromEdge(line) < 0.3;
  if (verses.has(line) && !underFirst) return true;
  if (!sameSize(line.size, above.size)) return true;
  if (HYPHENED.test(above.text) && LOWER.test(line.text)) return false;
  const ended = isEnded(above.text);
  // A long address broken at a line's end goes on in letters of its own.
  if (line.mono !== above.mono && (ended || stopsShort(above, line, right))) return true;
  if (line.opensBold && (ended || TERM.test(line.text))) return true;
  if (isWideGap(line, above, usual)) return ended || !LOWER.test(line.text);
  if (line.mono && !usual.mono) return false;
  // A title's lines, one in the middle under the other.
  const isBig = line.size >= usual.size * BIGGER;
  if (isBig && Math.abs(line.x0 + line.x1 - above.x0 - above.x1) < line.size) return false;
  const short = stopsShort(above, line, right);
  if (line.bold !== above.bold && short) return true;

  // A name's first letter may start any line of a sentence, and so may the dash after what was said: "— No — he said. / — Count again."
  const inSpeech = DASHED.test(line.text) && (underFirst || (group.length > 1 && Math.abs(line.x0 - above.x0) < line.size * 0.3));
  const isEntry = LISTED.test(line.text) && !INITIAL.test(line.text) && !inSpeech;
  if (isEntry && ended) return true;
  if (LISTED.test(line.text) && short) return true;

  const setIn = SET_IN * line.size;
  const further = line.x0 - above.x0;
  if (hanging) {
    const atLeft = line.x0 - edges.left < setIn;
    return atLeft && (ended || short || above.x0 - edges.left > setIn);
  }
  if (further > setIn) return ended || short;
  if (underFirst) return false;
  if (further < -setIn) {
    // Back out to the margin after a first line that's set in, or after a whole quote.
    if (group.length === 1) {
      const isAlone = fromEdge(above) > FURTHEST_IN && stopsShort(above, line, edges.right);
      const isAtEdge = fromEdge(line) < usual.indent + NEAR_INDENT;
      return (isAlone && isAtEdge) || (short && ended);
    }
    return ended || short;
  }
  if (short) return ended || right - above.x1 > (right - edges.left) / 4;
  // Two first lines one under the other: a full line of speech, and the next.
  const asFirst = usual.indent > 0 && Math.abs(fromEdge(line) - usual.indent) < NEAR_INDENT;
  return asFirst && ended && group.length === 1;
}

/** Whether the top of a column or a page carries on the paragraph the text stopped in. */
function carriesOn(line: Line, edges: Edges, open: Draft, usual: Measures): boolean {
  const above = lastLine(open);
  if (open.setting.contents && ENTRY.test(above.text)) return false;
  if (!sameSize(line.size, above.size) || line.mono !== above.mono) return false;
  if (HYPHENED.test(above.text)) return true;
  if (line.bold && !above.bold && !usual.bold) return false;
  if (LISTED.test(line.text)) return false;
  const short = stopsShort(above, line, open.lastEdges.right);
  if (LOWER.test(line.text)) return !short || !isEnded(above.text);
  const setIn = line.x0 - edges.left > line.size * SET_IN;
  // Words that start far in and end at the right edge stand there by themselves.
  const { left, right } = open.lastEdges;
  const aside = above.x0 - left > (right - left) / 4;
  if (setIn || short || aside) return false;
  // A full line that ends a sentence, in a book that sets first lines in: this one isn't, so it's no first line.
  return !isEnded(above.text) || usual.indent > 0;
}

function isCentred(lines: Line[], { left, right }: Edges): boolean {
  return lines.every((l) => {
    const before = l.x0 - left;
    const after = right - l.x1;
    return before > l.size * 1.5 && after > l.size * 1.5 && Math.abs(before - after) < Math.max(l.size * 1.5, (right - left) * 0.04);
  });
}

/** Whether lines are a heading by their size, their weight, or how they stand alone. */
function isHeading(lines: Line[], centred: boolean, above: number | null, usual: Measures): boolean {
  const text = lines.map((l) => l.text).join(' ');
  const words = wordCount(text);
  const capitals = isCapitals(text);
  if (!lettersOnly(text) && !/^\d{1,3}$/.test(text)) return false;
  if (words > 25 || lines.length > 5) return false;
  const [{ size }] = lines;
  // A stop at its end says it's a sentence, but for a number's own: "XII."
  const goesOn = /[,;:.]$/.test(text) && words > 3;
  if (size >= usual.size * BIGGER && !(goesOn && !capitals)) return true;
  if (lines.length > (capitals ? 4 : 2) || size < usual.size * 0.95 || (goesOn && !capitals)) return false;
  if (lines.every((l) => l.bold) && !usual.bold) return true;
  const alone = above === null || above > 1.5;
  if (!alone) return false;
  if (CHAPTER.test(text) && words <= 10) return true;
  if (capitals && words <= 12 && letterCount(text) > 3) return true;
  return centred && /^(?:\d{1,3}|[IVXL]{1,7})\.?$/.test(text);
}

/** Whether lines in letters as wide as each other are code, and not a letter or a message set so: those run on from line to line. */
function isCode(lines: Line[], { right }: Edges, usual: Measures): boolean {
  if (usual.mono || !lines.every((l) => l.mono)) return false;
  if (lines.length === 1) return true;
  const setIn = lines.slice(1).some((line, i) => line.x0 - lines[i].x0 > line.size / 2);
  const broken = lines.slice(1).some((line, i) => stopsShort(lines[i], line, right));
  return setIn || broken;
}

/** Whether a line that starts with a dash is someone speaking: set as the book's paragraphs are, not hung under its dash. */
function isSpeech(lines: Line[], { left }: Edges, usual: Measures): boolean {
  const [first, second] = lines;
  if (!DASHED.test(first.text)) return false;
  if (second && second.x0 > first.x0 + first.size * 0.3) return false;
  if (!isEnded(last(lines).text)) return false;
  return usual.indent === 0 || Math.abs((first.x0 - left) / first.size - usual.indent) < NEAR_INDENT;
}

function kindOf(lines: Line[], { edges, contents }: Setting, centred: boolean, above: number | null, usual: Measures): Kind {
  const [first] = lines;
  if (first.figure) return 'figure';
  if (isCode(lines, edges, usual)) return 'code';
  if (CAPTION.test(first.text)) return 'caption';
  if (contents && ENTRY.test(last(lines).text)) return 'text';
  if (isHeading(lines, centred, above, usual)) return 'heading';
  if (ORNAMENT.test(first.text) || isSpeech(lines, edges, usual)) return 'text';
  if (LISTED.test(first.text)) return 'item';
  const inFromLeft = lines.every((l) => l.x0 - edges.left > l.size);
  if (inFromLeft && lines.length > 1 && !centred) return 'quote';
  return 'text';
}

/** A group while its lines are gathered. */
interface Draft {
  lines: Placed[];
  /** Those in the column it starts in, and how that column is set: what it is goes by these. */
  own: Line[];
  setting: Setting;
  /** The edges of the column its last line is in. */
  lastEdges: Edges;
  above: number | null;
  kind?: Kind;
}

const lastLine = (draft: Draft) => last(draft.lines).line;

/** A quote's or a talk's one-line parts, as far in as the longer ones beside them. */
function settleQuotes(drafts: Draft[], kindIn: (draft: Draft) => Kind) {
  const besideQuote = (draft: Draft, other: Draft | undefined) => {
    if (!other || kindIn(other) !== 'quote' || other.setting !== draft.setting) return false;
    return other.own.some((l) => Math.abs(l.x0 - draft.own[0].x0) < l.size / 2);
  };
  const settle = (i: number) => {
    const draft = drafts[i];
    if (kindIn(draft) !== 'text' || draft.own.length > 1) return;
    if (besideQuote(draft, drafts[i - 1]) || besideQuote(draft, drafts[i + 1])) draft.kind = 'quote';
  };
  drafts.forEach((_, i) => settle(i));
  drafts.forEach((_, i) => settle(drafts.length - 1 - i));
}

/** The letter a list's entry, or someone's name, starts with. */
const initialOf = (draft: Draft | undefined) => (draft ? INITIAL.exec(draft.own[0].text)?.[1].codePointAt(0) : undefined);

/** "R. Penhale" on a line of its own is a name, unless the letter before or after it starts an entry beside it. */
function settleInitials(drafts: Draft[], kindIn: (draft: Draft) => Kind) {
  drafts.forEach((draft, i) => {
    const letter = initialOf(draft);
    if (letter === undefined || kindIn(draft) !== 'item') return;
    const listed = [i - 2, i - 1, i + 1, i + 2].some((n) => Math.abs((initialOf(drafts[n]) ?? 0) - letter) === 1);
    if (!listed) draft.kind = 'text';
  });
}

/** A book's groups of lines, in the order they're read. */
export function groupsOf(pages: Column[][], usual: Measures): Group[] {
  const drafts: Draft[] = [];
  /** The paragraph the text is in, which goes on past a figure or a page's end. */
  let open: Draft | null = null;
  let lastNote: Draft | null = null;

  const kindIn = (draft: Draft): Kind => {
    draft.kind ??= kindOf(draft.own, draft.setting, isCentred(draft.own, draft.setting.edges), draft.above, usual);
    return draft.kind;
  };

  pages.forEach((columns, page) => {
    const notes: Draft[] = [];
    let noteGoesOn = lastNote !== null && !isEnded(lastLine(lastNote).text);
    for (const column of columns) {
      const lines = withoutDropCaps(column.lines);
      const edges = edgesOf({ lines }, usual.size, usual.width, columns.length === 1 ? usual.margins[page % 2] : null, usual.indent);
      const firstNote = notesFrom(lines, usual, noteGoesOn);
      const setting: Setting = { edges, hanging: hangs(lines, edges), contents: isContents(lines), verses: versesIn(lines, edges, usual) };
      const begin = (line: Line, above: number | null, kind?: Kind): Draft => ({
        lines: [{ page, line }], own: [line], setting, lastEdges: edges, above, kind,
      });

      /** What the line above went into, or null at a column's top and under a figure. */
      let current: Draft | null = null;
      lines.slice(0, firstNote).forEach((line, i) => {
        if (line.figure) {
          drafts.push(begin(line, null, 'figure'));
          current = null;
          return;
        }
        const above = lines[i - 1];
        const captionDone = current?.kind === 'caption' && isWideGap(line, above, usual);
        if (current && !captionDone && !starts(line, above, current.own, rightAround(lines, i - 1, edges), setting, usual)) {
          current.lines.push({ page, line });
          if (current.setting === setting) current.own.push(line);
          return;
        }
        const caption = isCaption(lines, i) || isBesideFigure(lines, i, edges.right, usual);
        const aside = !caption && (!current || current.kind === 'caption');
        if (aside && open && !setting.contents && kindIn(open) !== 'heading' && carriesOn(line, edges, open, usual)) {
          open.lines.push({ page, line });
          open.lastEdges = edges;
          current = open;
          return;
        }
        const gap = above && !above.figure ? (line.y - above.y) / (line.size * usual.leading) : null;
        current = begin(line, gap, caption ? 'caption' : undefined);
        drafts.push(current);
        if (!current.kind) open = current;
      });

      for (const line of lines.slice(firstNote)) {
        const note = last(notes) ?? (noteGoesOn ? lastNote : null);
        if (note && !startsNote(line, note.lines[0].line)) note.lines.push({ page, line });
        else notes.push(begin(line, null, 'note'));
      }
      if (firstNote < lines.length) noteGoesOn = false;
    }
    drafts.push(...notes);
    lastNote = last(notes) ?? lastNote;
  });
  settleInitials(drafts, kindIn);
  settleQuotes(drafts, kindIn);
  return drafts.map((draft) => ({
    kind: kindIn(draft), lines: draft.lines, centred: isCentred(draft.own, draft.setting.edges), above: draft.above,
  }));
}
