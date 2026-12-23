import type { PDFDocumentProxy } from 'pdfjs-dist';
import { report } from '../lib/report';
import { outlineOf, readPdf, type PdfText } from './pdf/book';
import { keepText, keptText, printOfFile } from './pdf/keep';
import { LetterFiles, SignFonts } from './pdfFiles';
import { BookRefused } from './refused';
import type { FlowBook, PdfBook, PdfPages } from './types';

/** Rough words per PDF page, only used for time-left estimates. */
export const WORDS_PER_PDF_PAGE = 300;

type Pdfjs = typeof import('pdfjs-dist');

async function pdfTools(): Promise<Pdfjs> {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

async function openFile(pdfjs: Pdfjs, data: ArrayBuffer | Uint8Array, more: { maxImageSize?: number } = {}): Promise<PDFDocumentProxy> {
  const opening = pdfjs.getDocument({
    data,
    // It would write code from the file's own sums and run it; the page's policy (scripts/siteHeaders.ts) forbids that.
    isEvalSupported: false,
    CMapReaderFactory: LetterFiles,
    StandardFontDataFactory: SignFonts,
    ...more,
  });
  try {
    return await opening.promise;
  } catch (e) {
    // One that won't open would keep its worker and its bytes.
    void opening.destroy();
    throw e;
  }
}

/**
 * The PDF's text: as it was read before on this device, or read now. It's opened apart for that, with
 * its pictures left out, as a scan's take a tenth of a second a page and only their places are needed.
 */
async function textOf(pdfjs: Pdfjs, doc: PDFDocumentProxy, print: string, title: string): Promise<PdfText> {
  const kept = await keptText(print);
  if (kept) return kept;
  const words = await openFile(pdfjs, await doc.getData(), { maxImageSize: 1 });
  try {
    const text = await readPdf(words, title);
    await keepText(print, text);
    return text;
  } finally {
    void words.destroy();
  }
}

/** A PDF, opened: as chapters of text with its pages behind them, or as pages alone when it has no words to read. */
export async function openPdf(data: ArrayBuffer, fallbackTitle: string): Promise<FlowBook | PdfBook> {
  const pdfjs = await pdfTools();
  // Before it's opened: that takes the bytes away.
  const print = await printOfFile(data);
  const doc = await openFile(pdfjs, data).catch((e: Error) => {
    if (e.name === 'PasswordException') throw new BookRefused('is locked with a password');
    throw e;
  });

  const meta = await doc.getMetadata().catch(() => null);
  const info = (meta?.info ?? {}) as { Title?: string; Author?: string };
  const title = info.Title?.trim() || fallbackTitle;
  const author = info.Author?.trim() || '';
  const drawn: PdfPages['drawn'] = new Map();
  const cleanup = () => {
    for (const url of drawn.values()) void url.then((u) => URL.revokeObjectURL(u), () => {});
    void doc.destroy();
  };

  // One whose words can't be read still opens, as its pages.
  const text = await textOf(pdfjs, doc, print, title).catch((e: unknown) => {
    report(e);
    return null;
  });
  const pages: PdfBook = { kind: 'pdf', title, author, doc, cleanup, pages: doc.numPages, toc: [], words: doc.numPages * WORDS_PER_PDF_PAGE };
  if (!text?.readable) {
    const outline = await outlineOf(doc);
    return { ...pages, toc: outline.map((item) => ({ title: item.title, section: item.page, level: item.level })) };
  }
  return {
    kind: 'flow', title, author, cleanup,
    sections: text.sections,
    toc: text.toc,
    words: text.words,
    pdf: { ...pages, words: text.words, places: text.places, cuts: text.cuts, drawn, plain: text.plain },
  };
}

const COVER_WIDTH = 600;

/** The first page as a picture, for the book's cover. */
export async function pdfCover(doc: PDFDocumentProxy): Promise<Blob | undefined> {
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: COVER_WIDTH / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    // Pages without a background of their own are white on paper.
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return await new Promise<Blob | undefined>((done) => canvas.toBlob((b) => done(b ?? undefined), 'image/jpeg', 0.85));
  } catch {
    return undefined;
  }
}
