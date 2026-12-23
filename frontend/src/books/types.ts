import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Cut } from './pdf/book';
import type { Places } from './pdf/places';
import type { ListStatus, MangaKind } from '@breader/shared/manga';

/** CBZ: a manga or comic, its pages as pictures in a zip. */
export type Format = 'EPUB' | 'PDF' | 'TXT' | 'MD' | 'Text' | 'CBZ';

/** One chapter-sized chunk of a reflowable book, already sanitised. */
export interface Section {
  title: string;
  html: string;
  words: number;
  /** Its words run right to left, as in Arabic and Hebrew (books/direction.ts); left out otherwise. */
  dir?: 'rtl';
}

export interface TocItem {
  title: string;
  section: number;
  anchor?: string;
  level: number;
  /** Read somewhere else instead (a manga chapter its publisher puts up on its own site). */
  link?: string;
  /** Not in the book as it's open: going there opens it again at this place (books/remote.ts). */
  reopen?: Position;
}

export interface FlowBook {
  kind: 'flow';
  title: string;
  author: string;
  sections: Section[];
  toc: TocItem[];
  words: number;
  cover?: Blob;
  /** The series the file says it belongs to. */
  series?: { name: string; index?: number };
  /** What the file says it's about, as a shop shelves it: "Fiction / Fantasy / Epic". */
  subjects?: string[];
  /** The language the file says it's in ("pt-BR"). */
  lang?: string;
  /** Its pages turn right to left, as the file says: Arabic and Hebrew books, and Japanese ones. */
  turnsLeftward?: boolean;
  /** Most of its words run right to left; left out otherwise. */
  dir?: 'rtl';
  /** Read from a PDF: its pages, which it can be shown as too. */
  pdf?: PdfPages;
  cleanup?: () => void;
}

/** The pages a book read from a PDF comes from, and where its words are on them. */
export interface PdfPages extends PdfBook {
  places: Places;
  /** The pictures, tables and formulas in its text, each a part of a page. */
  cuts: Cut[];
  /** Those drawn so far, by their place in `cuts` (reader/pdfCuts.ts). They go when the book is let go of. */
  drawn: Map<number, Promise<string>>;
  /** It reads best as text, so it opens as text (pdf/book.ts). */
  plain: boolean;
}

/** A PDF as its pages alone: one with no words, or whose words can't be told. */
export interface PdfBook {
  kind: 'pdf';
  title: string;
  author: string;
  doc: PDFDocumentProxy;
  pages: number;
  toc: TocItem[];
  words: number;
  cleanup?: () => void;
}

/** A chapter of a manga read from a catalogue (books/remote.ts): where its pages start, and who made it. */
export interface RemoteChapter {
  id: string;
  /** "Ch. 12", or "Oneshot". */
  label: string;
  title: string | null;
  number: number | null;
  /** Its first page in the book, and how many it has: none for one read on its publisher's site. */
  first: number;
  pages: number;
  external: string | null;
  groups: Array<{ id: string; name: string }>;
  /** Not opened this time: a series on a Suwayomi source opens a few chapters at a time. */
  away?: boolean;
}

/** A manga or comic: its pages are pictures, out of the file one at a time as they're read. */
export interface MangaBook {
  kind: 'manga';
  title: string;
  author: string;
  pages: number;
  /** Page i's picture. */
  page(i: number): Promise<Blob>;
  /** Page i's size in pixels from its file's first bytes, or null when they don't say. */
  size(i: number): Promise<{ w: number; h: number } | null>;
  toc: TocItem[];
  words: number;
  series?: { name: string; index?: number };
  subjects?: string[];
  /**
   * Read from a catalogue: its name, the series' id and page there, and its chapters. Opened a few
   * chapters at a time, the chapters just before and after these, to open it again at. `origin`:
   * where the series is from (manga, manhwa, manhua or comics), null when its catalogue doesn't say,
   * or left out when its page couldn't be reached as it opened.
   */
  remote?: {
    name: string;
    series: string;
    page: string | null;
    origin?: MangaKind | null;
    chapters: RemoteChapter[];
    /** The best copy's name, when it isn't answering and this one is read instead (books/down.ts). */
    instead?: string;
    prev?: { label: string; at: Position };
    next?: { label: string; at: Position };
  };
  /** Where page i is in its catalogue, for one read from a catalogue: its chapter's id there and its page in it. */
  where?(i: number): { chapter: string; n: number };
  /**
   * Opened a few chapters at a time: the same book with the chapters after these added at its end,
   * or null when they can't be opened just now.
   */
  more?(): Promise<MangaBook | null>;
  /** How far through the whole series a place in the pages open is, for one opened a few chapters at a time. */
  progressOf?(exact: number, end: boolean): number;
  /**
   * How far through a series from a catalogue a place is, by its block, as the series is now:
   * chapters are added to it, and its copies have more or fewer. 1 past its last chapter.
   */
  progressAt?(block: number): number;
  /**
   * A place's block, and the page a place is at, for a book whose pages move as chapters are added
   * or change: a remote one keeps its places by chapter (books/remote.ts).
   */
  anchor?(page: number): number;
  locate?(pos: Position): number;
  /** At a place in a chapter with no number (an extra): the numbered chapters before it. Undefined in a numbered one. */
  readBefore?(pos: Position): number | undefined;
  cleanup?: () => void;
}

export type LoadedBook = FlowBook | PdfBook | MangaBook;

/** A place in a book: section, block (paragraph-level element) and character offset in that block. */
export interface Position {
  section: number;
  block: number;
  offset: number;
}

export interface BookRecord {
  id: string;
  title: string;
  author: string;
  format: Format;
  /**
   * file: stored in this browser. sample: bundled public-domain file. placeholder: preview data only.
   * shelf: a book in someone's shared library this reader hasn't started; starting it makes a copy here.
   * remote: a series read from a catalogue like MangaDex, through the laptop, by its url.
   */
  source: 'file' | 'sample' | 'placeholder' | 'shelf' | 'remote';
  /**
   * A sample's bundled file, or a remote book's series (mangadex:<id>, and :<language> when not
   * English), a shared one's too.
   */
  url?: string;
  shared: boolean;
  /** Taken out of the reader's own books but left in their shared library. */
  sharedOnly?: boolean;
  addedAt: number;
  words: number;
  /** A palette key from data/colors.ts. */
  color: string;
  hasCover?: boolean;
  /** Seed reading state; the stored ReadState wins once the book has been opened. */
  progress: number;
  line: string;
  lastOpened: number;
  /** Server ids of the stored file and cover, once uploaded. */
  fileId?: string;
  coverId?: string;
  /** True after the model's yes to its cover, false while it waits or after a no (then it isn't shown), none for one from before the check (server jobs/covers.ts). */
  coverOk?: boolean;
  /** The language its file is in, as the server's model told it (ISO 639-1 or 639-3; `und` while it can't be told), none until then (server jobs/langs.ts). */
  lang?: string;
  /** A copy of a book someone shared: the first book's id, however many copies away. Its file stays the sharer's. */
  origin?: string;
  /** The series its file names, and its number in it. */
  series?: string;
  seriesIndex?: number;
  /** The genres it was added with (shared genres.ts), joined by commas: the uploader's picks. */
  genre?: string;
  /**
   * True when it's 18+, false when not, none until known: a manga series as its site rates it
   * (server jobs/adult.ts), a book as the model read it (jobs/adultBooks.ts).
   */
  adult?: boolean;
}

/** Changes a reader makes to a book's card: name, colour, favourite. */
export interface BookEdit {
  title?: string;
  color?: string;
  favorite?: boolean;
  /** The reader's own series for it; '' takes it out of the one its file names. */
  series?: string;
  seriesIndex?: number;
  /** The reader's own genres for it; '' files it under none, whatever it was added with. */
  genre?: string;
  /** Lets an AI read along, for Revisit and 2 voices. */
  ai?: boolean;
  /** The reader's own 18+ mark, over the one it has: false is kept, as it says it isn't. */
  adult?: boolean;
  /** Where it is on the reader's list, as brought in from AniList or MyAnimeList; none goes by how far it's read. */
  status?: ListStatus;
  /** False keeps a series off the reader's connected AniList and MyAnimeList; none sends it. */
  track?: boolean;
  /** Someone else turned the AI switch on for it first, as the server says. Never sent back. */
  aiElsewhere?: boolean;
}

export interface ReadState {
  pos?: Position;
  progress: number;
  line: string;
  lastOpened: number;
  words?: number;
  /** Words read so far: pages turned forward, not jumps. Only grows. */
  wordsRead?: number;
  /** How far the reader has really read, whatever page the book is open at (books/mark.ts). */
  mark?: ReadMark;
}

/** The furthest place read on purpose. n counts the times the book has been read again. */
export interface ReadMark {
  pos: Position;
  progress: number;
  line: string;
  n?: number;
  /** In a manga's chapter with no number (an extra): the numbered chapters read before it, for the lists. */
  chapters?: number;
}
