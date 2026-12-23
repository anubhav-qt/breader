// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PdfPages } from '../../books/types';
import { fillCuts } from './pdfCuts';

/** A cut 100 points wide, on a page that notes how large it's drawn. */
function bookWithCut() {
  const scales: number[] = [];
  const page = {
    rotate: 0,
    getViewport: ({ scale }: { scale: number }) => { scales.push(scale); return {}; },
    render: () => ({ promise: Promise.resolve() }),
    cleanup: () => true,
  };
  const cut = { page: 0, turn: 0, box: { x0: 3, y0: 3, x1: 97, y1: 97 } };
  const pdf = { doc: { getPage: async () => page }, cuts: [cut], drawn: new Map() } as unknown as PdfPages;
  return { pdf, scales };
}

/** A chapter with one picture, which has no width until the next frame. */
function chapterWithPicture() {
  const flow = document.createElement('div');
  flow.innerHTML = '<img data-cut="0">';
  const image = flow.querySelector('img')!;
  let width = 0;
  Object.defineProperty(image, 'clientWidth', { get: () => width });
  requestAnimationFrame(() => { width = 600; });
  return { flow, image };
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(new Blob(['picture'])));
  URL.createObjectURL = () => 'blob:cut';
});
afterEach(() => { vi.restoreAllMocks(); });

it('draws a picture twice as large as it’s shown, once its width is known', async () => {
  const { pdf, scales } = bookWithCut();
  const { flow, image } = chapterWithPicture();
  fillCuts(flow, pdf);
  await vi.waitFor(() => expect(image.src).toBe('blob:cut'));
  expect(scales).toEqual([12]);
});

it('draws nothing for a chapter left at once', async () => {
  const { pdf, scales } = bookWithCut();
  fillCuts(chapterWithPicture().flow, pdf)();
  await new Promise((done) => { setTimeout(done, 60); });
  expect(scales).toEqual([]);
});
