import { numberOf, pickChapters } from '@breader/shared/manga';
import { listOf, remoteOf } from '../../../books/remote';
import type { MangaBook, RemoteChapter } from '../../../books/types';
import { Matcher, type PageLooks } from './match';
import { drawn, pageLooks } from './pictures';

/*
 * Coloured pages (features/manga/coloured.ts): each grey page read, shown from the series' colour
 * copy, the chapter of the same number there and the page in it that looks the same (match.ts). A
 * page the colour copy hasn't got stays grey. The colour page is drawn to the grey one's shape, so
 * the page never moves as it changes, and its panels are where they were.
 */

const kept = () => import('../../../books/kept');

/** A colour chapter: its id, and how many pages it has. */
interface ColourChapter {
  id: string;
  pages: number;
}

/** One grey chapter against its colour chapter, its pages matched one after another. */
interface Pairing {
  colour: ColourChapter;
  matcher: Matcher;
  /** The colour pages fetched lately, to draw the one found without fetching it again. */
  files: Map<number, Promise<Blob | null>>;
  /** The page being matched: the next waits for it, so each starts from where the last was found. */
  turn: Promise<unknown>;
}

/** Colour pages kept to draw from, per chapter: what a page or two either side looks at. */
const FILES_KEPT = 20;
/** Chapters whose colour pages are kept: the one read and the one before or after it. */
const CHAPTERS_KEPT = 2;

export class Tint {
  private chapters: Promise<Map<number, ColourChapter>> | null = null;
  private pairings = new Map<string, Promise<Pairing | null>>();
  /** The pairings read lately, the latest first: those further back let go of their colour pages. */
  private recent: Pairing[] = [];

  /** The colour copy's url (books/remote.ts). */
  readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  /**
   * Page i of the book in colour, from its grey picture, or null when the colour copy hasn't got it.
   * wanted: false once the page is far from the screen, so a page scrolled past isn't matched.
   */
  async page(book: MangaBook, i: number, grey: Blob, wanted: () => boolean): Promise<Blob | null> {
    const at = book.where?.(i);
    if (!at) return null;
    const chapter = book.remote?.chapters.find((c) => c.id === at.chapter);
    if (!chapter || chapter.number === null) return null;
    const pairing = await this.pairingOf(chapter, chapter.number);
    if (!pairing) return null;
    this.readNow(pairing);
    const run = pairing.turn.then(() => this.tint(pairing, at.n, grey, wanted));
    pairing.turn = run.catch(() => {});
    return run;
  }

  private async tint(pairing: Pairing, n: number, grey: Blob, wanted: () => boolean): Promise<Blob | null> {
    if (!wanted()) return null;
    const { looks, shape, coloured } = await pageLooks(grey);
    // A page in colour already (a cover, the colour pages a chapter opens with) is kept as it is.
    if (coloured) return null;
    const match = await pairing.matcher.match(n, looks);
    if (!match) return null;
    const file = await fileIn(pairing.files, pairing.colour.id, match.page);
    if (!file) return null;
    return drawn(file, match, shape);
  }

  /** A pairing read now: the latest, and those read before it past CHAPTERS_KEPT let go of their pages. */
  private readNow(pairing: Pairing) {
    this.recent = [pairing, ...this.recent.filter((p) => p !== pairing)];
    for (const p of this.recent.slice(CHAPTERS_KEPT)) p.files.clear();
    this.recent = this.recent.slice(0, CHAPTERS_KEPT);
  }

  /** The colour copy's chapters, by number: those with pages here. */
  private chaptersOf(): Promise<Map<number, ColourChapter>> {
    if (!this.chapters) {
      this.chapters = colourChapters(this.url);
      this.chapters.catch(() => { this.chapters = null; });
    }
    return this.chapters;
  }

  /** A grey chapter's colour chapter, matched as its pages are read; null when the colour copy hasn't got it. */
  private pairingOf(chapter: RemoteChapter, number: number): Promise<Pairing | null> {
    let going = this.pairings.get(chapter.id);
    if (!going) {
      going = this.pair(chapter, number);
      this.pairings.set(chapter.id, going);
      // One that failed (the site away) is asked again at the next page.
      going.catch(() => this.pairings.delete(chapter.id));
    }
    return going;
  }

  private async pair(chapter: RemoteChapter, number: number): Promise<Pairing | null> {
    const colour = (await this.chaptersOf()).get(number);
    if (!colour) return null;
    let pages = colour.pages;
    if (pages <= 0) pages = await (await kept()).countPages(colour.id);
    const files = new Map<number, Promise<Blob | null>>();
    // Each colour page looked at once: the pages either side look at it again.
    const looks = new Map<number, Promise<PageLooks | null>>();
    const matcher = new Matcher(chapter.pages, pages, (j) => {
      let seen = looks.get(j);
      if (!seen) {
        seen = lookAt(files, colour.id, j);
        looks.set(j, seen);
      }
      return seen;
    });
    return { colour: { id: colour.id, pages }, files, matcher, turn: Promise.resolve() };
  }
}

/** The colour copy's chapters with pages, by number: its group's, filled in by the rest as a book's are. */
async function colourChapters(url: string): Promise<Map<number, ColourChapter>> {
  const w = remoteOf(url);
  const out = new Map<number, ColourChapter>();
  if (!w) return out;
  for (const c of pickChapters(await listOf(w), w.group)) {
    const number = numberOf(c);
    if (number === null || c.external || out.has(number)) continue;
    out.set(number, { id: c.id, pages: c.pages });
  }
  return out;
}

/** How a colour chapter's page j looks, or null when it won't come or open. */
async function lookAt(files: Map<number, Promise<Blob | null>>, chapter: string, j: number): Promise<PageLooks | null> {
  const file = await fileIn(files, chapter, j);
  if (!file) return null;
  try {
    return (await pageLooks(file)).looks;
  } catch {
    return null;
  }
}

/** A colour chapter's page j, kept a while in files; null when it won't come. */
function fileIn(files: Map<number, Promise<Blob | null>>, chapter: string, j: number): Promise<Blob | null> {
  let file = files.get(j);
  if (!file) {
    file = kept().then((k) => k.pageFor(chapter, j)).catch(() => null);
    files.set(j, file);
    if (files.size > FILES_KEPT) {
      const oldest = files.keys().next().value;
      if (oldest !== undefined) files.delete(oldest);
    }
  }
  return file;
}
