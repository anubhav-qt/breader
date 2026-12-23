import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/**
 * How the letters of a Chinese, Japanese or Korean font are numbered, when the PDF only names the
 * font. Without these its words are missing. pdf.js wants the slash at the end.
 */
const LETTERS = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'cmaps/');

/** A PDF opened with pdf.js. Its pictures are left out: only its words and where they are matter here. */
export async function openPdf(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjs.getDocument({
    data: bytes.slice(), isEvalSupported: false, disableFontFace: true, maxImageSize: 1, verbosity: 0,
    cMapUrl: LETTERS, cMapPacked: true,
  }).promise;
}
