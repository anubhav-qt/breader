import { knownKind, type AniCard, type MangaKind } from '@breader/shared';

/*
 * The names of the series the server knows, looked through as a reader types: a name, or one of its
 * words, starting with what's typed, or close to it, a letter or two off ("solo levelling" finds Solo
 * Leveling). A letter typed twice or once is the same letter ("yunna" finds Yuuna). All in memory,
 * a look asks no one. NameIndex holds anything with names (the walk's shelf, shelf.ts); Names holds
 * AniList's cards from Browse's lists.
 */

/** A name keyed as a search is: lower case, no accents or spaces, doubled letters once, and where each word starts. */
export interface Keyed {
  key: string;
  /** starts[j]: a word starts at key[j]. */
  starts: boolean[];
}

/** Something with names, and what a look may leave out by. */
export interface Named<T> {
  item: T;
  kind: MangaKind | null;
  adult: boolean;
  names: string[];
  /** A doujinshi or an anthology: found only by a name typed over SIDE_CLOSE right, after the rest. */
  side?: boolean;
}

interface Known<T> {
  named: Named<T>;
  /** Its place, the most read first. */
  rank: number;
  keys: Keyed[];
}

/** One thing a look found, and how close. */
export interface Hit<T> {
  item: T;
  /** Letters off. */
  d: number;
  /** Close only in a later word of its name. */
  inWord: boolean;
  /** What's typed is one of its whole names. */
  exact: boolean;
  /** A doujinshi or an anthology. */
  side: boolean;
  /** Its names as keyed (Keyed.key), a doujinshi's also without what says it's one. */
  keys: string[];
}

/** What a look wants. */
export interface NamesAsk {
  q: string;
  adult: boolean;
  adultOnly: boolean;
  kinds: MangaKind[];
}

/** The most names a look gives. */
export const MOST_NAMES_SHOWN = 8;

/** How right a doujinshi's whole name must be typed for a look to find it: over 90% of its letters. */
export const SIDE_CLOSE = 0.9;

/**
 * A word as a key: romaji's long vowels spelt short (Haikyuu, Shounen), and any letter typed twice
 * or more once ("yunna", "Fullmetal"), as readers spell them either way.
 */
function foldWord(word: string): string {
  const short = word.replace(/uu/g, 'u').replace(/ou/g, 'o');
  return short.replace(/(\p{L})\1+/gu, '$1');
}

/** A name's words as keys, without a "the" in front. */
function wordsOf(name: string): string[] {
  const bare = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const parts = bare.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (parts.length > 1 && parts[0] === 'the') parts.shift();
  const words: string[] = [];
  for (const p of parts) {
    const w = foldWord(p);
    if (w) words.push(w);
  }
  return words;
}

export function keyed(name: string): Keyed {
  const words = wordsOf(name);
  let key = '';
  const starts: boolean[] = [];
  for (const w of words) {
    starts.push(true);
    for (let i = 1; i < w.length; i++) starts.push(false);
    key += w;
  }
  starts.push(false);
  return { key, starts };
}

/** How many letters a search may be off by: none while it's short, more as it gets longer. */
export function slackOf(length: number): number {
  if (length <= 3) return 0;
  if (length <= 7) return 1;
  return 2;
}

/** Rows reused from one name to the next, so a look makes no garbage: grown as names need. */
let rowsFor = 0;
let twoBack = new Int32Array(0);
let oneBack = new Int32Array(0);
let row = new Int32Array(0);

function roomFor(n: number) {
  if (n <= rowsFor) return;
  rowsFor = n * 2;
  twoBack = new Int32Array(rowsFor);
  oneBack = new Int32Array(rowsFor);
  row = new Int32Array(rowsFor);
}

/**
 * How far q is from the start of a name, or of one of its words when anyWord, that starts with q's
 * first letter: letters to change, add, take out or swap round, past which the name may go on
 * ("solo lev" is 0 from Solo Leveling). Gives up, with slack + 1, once it's past slack.
 */
export function distance(q: string, name: Keyed, slack: number, anyWord: boolean): number {
  const n = name.key.length;
  const over = slack + 1;
  roomFor(n + 1);
  // prev[j]: q's first i letters matched to the name up to j, starting at a word's start.
  let before = twoBack;
  let prev = oneBack;
  let cur = row;
  // A name, or word, starts with q's first letter: a slip is seldom the first letter typed.
  const first = q.charCodeAt(0);
  for (let j = 0; j <= n; j++) {
    let free = j === 0;
    if (anyWord) free = name.starts[j];
    if (free && name.key.charCodeAt(j) !== first) free = false;
    if (free) prev[j] = 0;
    else prev[j] = over;
  }
  for (let i = 1; i <= q.length; i++) {
    const letter = q.charCodeAt(i - 1);
    const last = q.charCodeAt(i - 2);
    cur[0] = Math.min(over, prev[0] + 1);
    let least = cur[0];
    for (let j = 1; j <= n; j++) {
      let cost = 1;
      if (letter === name.key.charCodeAt(j - 1)) cost = 0;
      let d = prev[j - 1] + cost;
      if (prev[j] + 1 < d) d = prev[j] + 1;
      if (cur[j - 1] + 1 < d) d = cur[j - 1] + 1;
      // Two letters swapped round ("levle").
      if (i > 1 && j > 1 && letter === name.key.charCodeAt(j - 2) && last === name.key.charCodeAt(j - 1)) {
        if (before[j - 2] + 1 < d) d = before[j - 2] + 1;
      }
      if (d > over) d = over;
      cur[j] = d;
      if (d < least) least = d;
    }
    if (least >= over) return over;
    const spare = before;
    before = prev;
    prev = cur;
    cur = spare;
  }
  let best = over;
  for (let j = 0; j <= n; j++) {
    if (prev[j] < best) best = prev[j];
  }
  return best;
}

/** Letters to change, add or take out to make a into b, both whole. */
function wholeDistance(a: string, b: string): number {
  let prev: number[] = [];
  for (let j = 0; j <= b.length; j++) prev.push(j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      let cost = 1;
      if (a[i - 1] === b[j - 1]) cost = 0;
      cur.push(Math.min(prev[j - 1] + cost, prev[j] + 1, cur[j - 1] + 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** How much of a whole name q gets right, 0 to 1: its letters less those off, over the longer of the two. */
export function rightOf(q: string, name: Keyed): number {
  const longer = Math.max(q.length, name.key.length);
  if (longer === 0) return 0;
  return 1 - wholeDistance(q, name.key) / longer;
}

/** Whether q names one of a doujinshi's whole names over SIDE_CLOSE right. */
function namesWhole(q: string, names: Keyed[]): boolean {
  for (const name of names) {
    // Lengths this far apart can't be: no need to count the letters off.
    const longer = Math.max(q.length, name.key.length);
    if (Math.abs(q.length - name.key.length) >= longer * (1 - SIDE_CLOSE)) continue;
    if (rightOf(q, name) > SIDE_CLOSE) return true;
  }
  return false;
}

/** What sites add to a doujinshi's name to say it's one: "Naruto - Gift (Doujinshi)", "Blue Lock dj - Lock". */
const SIDE_MARKS = [/[([{]\s*(?:doujin(?:shi)?|anthology)\s*[)\]}]/gi, /(?:^|\s)dj(?=\s|$)/gi];

/** A doujinshi's names, each also without what says it's one, as readers type it. */
export function sideNames(names: string[]): string[] {
  const out: string[] = [];
  for (const name of names) {
    out.push(name);
    let bare = name;
    for (const mark of SIDE_MARKS) bare = bare.replace(mark, ' ');
    bare = bare.trim();
    if (bare && bare !== name) out.push(bare);
  }
  return out;
}

/** Whether what's typed names one of a doujinshi's whole names over SIDE_CLOSE right: one a search may show. */
export function namedWhole(typed: string, names: string[]): boolean {
  const q = keyed(typed).key;
  if (!q) return false;
  return namesWhole(q, sideNames(names).map(keyed));
}

/** How close a series' names come to q: the closest, and whether that's only in a later word. */
function closestOf(q: string, names: Keyed[], slack: number): { d: number; inWord: boolean } {
  // Any word first: most names aren't near at all, and that's found as quickly either way.
  let d = slack + 1;
  for (const name of names) {
    const any = distance(q, name, slack, true);
    if (any < d) d = any;
    if (d === 0) break;
  }
  if (d > slack) return { d, inWord: false };
  for (const name of names) {
    if (distance(q, name, slack, false) === d) return { d, inWord: false };
  }
  return { d, inWord: true };
}

/** Whether a thing is one a look wants: of a kind asked for, and 18+ only as asked. */
function wanted(named: Named<unknown>, ask: NamesAsk): boolean {
  if (ask.adultOnly && !named.adult) return false;
  if (!ask.adult && !ask.adultOnly && named.adult) return false;
  const kind = knownKind(named.kind);
  // One of no known kind (a comic too) is any look's: every look is a search by name.
  if (kind === null) return true;
  return ask.kinds.includes(kind);
}

interface Placed {
  exact: boolean;
  side: boolean;
  d: number;
  inWord: boolean;
  rank: number;
}

/**
 * Originals before doujinshi, then whole names, then the closest, at a name's start before in a
 * later word, then the most read.
 */
function byCloseness(a: Placed, b: Placed): number {
  if (a.side !== b.side) {
    if (a.side) return 1;
    return -1;
  }
  if (a.exact !== b.exact) {
    if (a.exact) return -1;
    return 1;
  }
  if (a.d !== b.d) return a.d - b.d;
  if (a.inWord !== b.inWord) {
    if (a.inWord) return 1;
    return -1;
  }
  return a.rank - b.rank;
}

export class NameIndex<T> {
  private known = new Map<string, Known<T>>();
  /** Each whole name (keyed), and what goes by it. */
  private whole = new Map<string, Set<string>>();

  /** A thing seen at this place; seen again higher, it keeps the higher place. */
  add(id: string, named: Named<T>, rank: number): void {
    const had = this.known.get(id);
    let best = rank;
    if (had && had.rank < rank) best = had.rank;
    const keys: Keyed[] = [];
    const seen = new Set<string>();
    let names = named.names;
    if (named.side) names = sideNames(names);
    for (const n of names) {
      const k = keyed(n);
      if (!k.key || seen.has(k.key)) continue;
      seen.add(k.key);
      keys.push(k);
    }
    this.known.set(id, { named, rank: best, keys });
    for (const k of keys) {
      let ids = this.whole.get(k.key);
      if (!ids) {
        ids = new Set();
        this.whole.set(k.key, ids);
      }
      ids.add(id);
    }
  }

  /**
   * The one known kind of what goes by this whole name, doujinshi only with doujinshi; null when
   * nothing does, or things of two kinds do (two series of one name).
   */
  kindNamed(name: string, side: boolean): MangaKind | null {
    const key = keyed(name).key;
    if (!key) return null;
    const ids = this.whole.get(key);
    if (!ids) return null;
    let found: MangaKind | null = null;
    for (const id of ids) {
      const k = this.known.get(id);
      if (!k) continue;
      if ((k.named.side === true) !== side) continue;
      const kind = knownKind(k.named.kind);
      if (kind === null) continue;
      if (found !== null && found !== kind) return null;
      found = kind;
    }
    return found;
  }

  has(id: string): boolean {
    return this.known.has(id);
  }

  get size(): number {
    return this.known.size;
  }

  /**
   * Everything within a letter or two of q, the closest first (byCloseness). A doujinshi only when q
   * is its whole name, over SIDE_CLOSE right; one named whole leads only when no original is.
   * None when q has no letters or numbers.
   */
  hits(ask: NamesAsk): Array<Hit<T> & { rank: number }> {
    const q = keyed(ask.q).key;
    if (!q) return [];
    const slack = slackOf(q.length);
    const hits: Array<Hit<T> & { rank: number }> = [];
    for (const k of this.known.values()) {
      if (!wanted(k.named, ask)) continue;
      const side = k.named.side === true;
      if (side && !namesWhole(q, k.keys)) continue;
      const { d, inWord } = closestOf(q, k.keys, slack);
      if (d > slack) continue;
      const exact = k.keys.some((x) => x.key === q);
      const keys = k.keys.map((x) => x.key);
      hits.push({ item: k.named.item, d, inWord, exact, side, keys, rank: k.rank });
    }
    hits.sort(byCloseness);
    // An original named whole is first already; with none, a doujinshi named whole is what's asked for.
    const whole = hits.findIndex((h) => h.exact);
    if (whole > 0) {
      const [named] = hits.splice(whole, 1);
      hits.unshift(named);
    }
    return hits;
  }

  /**
   * The things whose names are closest to q, the most read first: those starting with it before
   * those with a word that does. Of those a letter or two off, only the closest, and only those at
   * a name's start when there are some.
   */
  look(ask: NamesAsk, most = MOST_NAMES_SHOWN): T[] {
    return this.closest(ask, most).map((h) => h.item);
  }

  /** look's, as hits. */
  closest(ask: NamesAsk, most = MOST_NAMES_SHOWN): Array<Hit<T> & { rank: number }> {
    const hits = this.hits(ask);
    if (hits.length === 0) return [];
    let closest = hits[0].d;
    for (const h of hits) {
      if (h.d < closest) closest = h.d;
    }
    let shown = hits.filter((h) => h.d === closest);
    // A letter or two off at a name's start says more than in a later word ("narto" is Naruto, not The Art of…).
    const atStart = shown.some((h) => !h.inWord);
    if (closest > 0 && atStart) shown = shown.filter((h) => !h.inWord);
    // Whole names aren't put first here: a list of names typed into is in the lists' order.
    shown.sort((a, b) => byCloseness({ ...a, exact: false }, { ...b, exact: false }));
    return shown.slice(0, most);
  }
}

/** AniList's cards from Browse's lists, as they're fetched or warmed. */
export class Names {
  private index = new NameIndex<AniCard>();

  /** A series seen in a list, at that place in it; seen again higher, it keeps the higher place. */
  add(card: AniCard, rank: number): void {
    this.index.add(String(card.id), { item: card, kind: card.kind, adult: card.adult, names: [card.title, ...card.names] }, rank);
  }

  get size(): number {
    return this.index.size;
  }

  /** The one known kind of the series going by this whole name (NameIndex kindNamed). */
  kindNamed(name: string): MangaKind | null {
    return this.index.kindNamed(name, false);
  }

  look(ask: NamesAsk, most = MOST_NAMES_SHOWN): AniCard[] {
    return this.index.look(ask, most);
  }
}
