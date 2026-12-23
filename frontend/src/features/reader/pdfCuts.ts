import type { Cut } from '../../books/pdf/book';
import type { PdfPages } from '../../books/types';

/*
 * A PDF's pictures, tables and formulas in its text: each is a part of a page, drawn at twice the
 * size it's shown so it stays sharp, one after another once its chapter is on screen.
 */

/** Room around a cut, in points, so no letter's edge is lost. */
const ROOM = 3;
/** The most a cut is drawn at, in pixels across: a phone's memory is small. */
const WIDEST = 2400;

async function draw(pdf: PdfPages, { page: index, box, turn }: Cut, shownWidth: number): Promise<string> {
  const page = await pdf.doc.getPage(index + 1);
  const x0 = box.x0 - ROOM;
  const y0 = box.y0 - ROOM;
  const w = box.x1 - box.x0 + ROOM * 2;
  const h = box.y1 - box.y0 + ROOM * 2;
  const pixels = Math.min(WIDEST, Math.max(w, shownWidth) * Math.max(2, window.devicePixelRatio || 1));
  const scale = pixels / w;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const context = canvas.getContext('2d')!;
  const rotation = (page.rotate + 360 - turn * 90) % 360;
  const viewport = page.getViewport({ scale, rotation, offsetX: -x0 * scale, offsetY: -y0 * scale });
  await page.render({ canvasContext: context, viewport }).promise;
  // pdf.js keeps the page's drawing steps otherwise.
  page.cleanup();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  canvas.width = 0;
  if (!blob) throw new Error('No picture came of it.');
  return URL.createObjectURL(blob);
}

function cutUrl(pdf: PdfPages, n: number, shownWidth: number): Promise<string> {
  let url = pdf.drawn.get(n);
  if (!url) {
    url = draw(pdf, pdf.cuts[n], shownWidth);
    pdf.drawn.set(n, url);
    url.catch(() => pdf.drawn.delete(n));
  }
  return url;
}

/** Draws the cuts in a chapter on screen. The function given back stops it. */
export function fillCuts(flow: HTMLElement, pdf: PdfPages): () => void {
  let live = true;
  const images = Array.from(flow.querySelectorAll<HTMLImageElement>('img[data-cut]'));
  void (async () => {
    // A chapter just put on screen has its width a frame later.
    await new Promise(requestAnimationFrame);
    for (const image of images) {
      if (!live) return;
      const url = await cutUrl(pdf, Number(image.dataset.cut), image.clientWidth).catch(() => null);
      if (live && url) image.src = url;
    }
  })();
  return () => { live = false; };
}
