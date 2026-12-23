import { downloadFile } from '../data/sync';
import { store } from '../lib/store';
import { countWords } from '../lib/format';
import { decodeText } from './decode';
import { plainNumbers } from './bigLetter';
import { giveDirections } from './direction';
import { escapeHtml } from './escape';
import { refuseBlank } from './refused';
import type { BookRecord, FlowBook, Format, LoadedBook, Position } from './types';

export const ACCEPT =
  '.epub,.pdf,.txt,.md,.markdown,.cbz,.zip,application/epub+zip,application/pdf,text/plain,text/markdown,application/vnd.comicbook+zip,application/zip';

export function detectFormat(file: File): Format | null {
  const name = file.name.toLowerCase();
  if (name.endsWith('.epub') || file.type === 'application/epub+zip') return 'EPUB';
  if (name.endsWith('.pdf') || file.type === 'application/pdf') return 'PDF';
  // A zip that isn't an EPUB is a manga or comic's pages.
  if (/\.(cbz|zip)$/.test(name) || /^application\/(vnd\.comicbook\+zip|x-cbz|zip|x-zip-compressed)$/.test(file.type)) return 'CBZ';
  if (name.endsWith('.md') || name.endsWith('.markdown') || file.type === 'text/markdown') return 'MD';
  if (name.endsWith('.txt') || file.type.startsWith('text/')) return 'TXT';
  return null;
}

/** Pasted text is Markdown if it looks like it, plain text otherwise. */
export function looksLikeMarkdown(text: string): boolean {
  return /^(#{1,3} |\* |- |> |```)/m.test(text);
}

/** Unseen marks that turn the words after them round, as some systems put in a file's name. */
const TURNING_MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export const titleFromName = (name: string) =>
  name.replace(TURNING_MARKS, '').replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase());

/** A file or pasted text, opened. A file that can't be a book here is refused with its reason (refused.ts). */
export async function parseSource(input: Blob | string, format: Format, fallbackTitle: string): Promise<LoadedBook> {
  const book = await parsed(input, format, fallbackTitle);
  if (book.kind === 'flow') {
    refuseBlank(book);
    giveDirections(book);
    plainNumbers(book);
  }
  return book;
}

async function parsed(input: Blob | string, format: Format, fallbackTitle: string): Promise<LoadedBook> {
  const text = async () => {
    if (typeof input === 'string') return input;
    return decodeText(new Uint8Array(await input.arrayBuffer()));
  };
  // Parsers load on demand, so the library opens without them.
  switch (format) {
    case 'EPUB':
      return (await import('./epub')).parseEpub(input as Blob, fallbackTitle);
    case 'PDF':
      return (await import('./pdf')).openPdf(await (input as Blob).arrayBuffer(), fallbackTitle);
    case 'CBZ':
      return (await import('./manga')).openManga(input as Blob, fallbackTitle);
    case 'MD':
      return (await import('./markdown')).parseMarkdown(await text(), fallbackTitle);
    case 'Text': {
      const t = await text();
      if (looksLikeMarkdown(t)) return (await import('./markdown')).parseMarkdown(t, fallbackTitle);
      return (await import('./text')).parseText(t, fallbackTitle);
    }
    default:
      return (await import('./text')).parseText(await text(), fallbackTitle);
  }
}

function placeholderBook(rec: BookRecord): FlowBook {
  const html =
    `<h2>${escapeHtml(rec.title)}</h2>` +
    `<p class="ph-author">${escapeHtml(rec.author)}</p>` +
    `<p>${escapeHtml(rec.line)}</p>` +
    `<p class="ph-note">This is a placeholder book, so only this line is here. Use Add book in the library to read a real file.</p>`;
  return {
    kind: 'flow',
    title: rec.title,
    author: rec.author,
    sections: [{ title: rec.title, html, words: countWords(rec.line) }],
    toc: [],
    words: countWords(rec.line),
  };
}

/** A book's cover: the one it carries, its first picture, or a PDF's or manga's first page. */
export async function coverOf(book: LoadedBook): Promise<Blob | undefined> {
  if (book.kind === 'flow' && !book.pdf) return book.cover;
  if (book.kind === 'manga') return (await import('./manga')).mangaCover(book);
  const { doc } = book.kind === 'pdf' ? book : book.pdf!;
  return (await import('./pdf')).pdfCover(doc);
}

const cache = new Map<string, LoadedBook>();
/** Books still opening: asked again meanwhile, it's the same book, with its pictures at the same URLs. */
const opening = new Map<string, Promise<LoadedBook>>();

/** A book to read, opened. `at` is the place it opens at, for a series opened a few chapters at a time. */
export async function loadRecord(rec: BookRecord, at?: Position): Promise<LoadedBook> {
  const hit = cache.get(rec.id) ?? opening.get(rec.id);
  if (hit) return hit;
  const going = openRecord(rec, at).finally(() => opening.delete(rec.id));
  opening.set(rec.id, going);
  return going;
}

/** A book opened for its caller alone, who lets go of it when done (`cleanup`): one open in the reader isn't touched. */
export async function openApart(rec: BookRecord, at?: Position): Promise<LoadedBook> {
  if (rec.source === 'placeholder') return placeholderBook(rec);
  if (rec.source === 'remote') {
    // A series from a catalogue: its chapters as they are now, its pages as they're read.
    return (await import('./remote')).openRemote(rec, at);
  }
  if (rec.source === 'sample' && rec.url) {
    const res = await fetch(rec.url);
    if (!res.ok) throw new Error(`Couldn't load ${rec.url}`);
    return parseSource(await res.blob(), rec.format, rec.title);
  }
  let data: Blob | string | undefined;
  // One that can't be read here is fetched, when the server has it.
  if (rec.fileId) data = await store.find(`file:${rec.id}`);
  else data = await store.get(`file:${rec.id}`);
  // Added in another browser: fetch it once, then it's kept here too.
  if (data === undefined && rec.fileId) {
    data = await downloadFile(rec.fileId, !!rec.origin || rec.source === 'shelf');
    await store.set(`file:${rec.id}`, data);
  }
  if (data === undefined) {
    throw new Error('This book’s file isn’t on the server. Open it in the browser that added it, or remove it and add the file again.');
  }
  return parseSource(data, rec.format, rec.title);
}

async function openRecord(rec: BookRecord, at?: Position): Promise<LoadedBook> {
  const book = await openApart(rec, at);
  // A series from a Suwayomi source opens around its place, so it isn't kept to open again elsewhere.
  if (rec.source === 'remote' && rec.url?.startsWith('sw:')) return book;
  cache.set(rec.id, book);
  // Keep the three most recent books parsed.
  while (cache.size > 3) {
    const [oldest] = cache.keys();
    cache.get(oldest)?.cleanup?.();
    cache.delete(oldest);
  }
  return book;
}

export function forget(id: string) {
  cache.get(id)?.cleanup?.();
  cache.delete(id);
}
