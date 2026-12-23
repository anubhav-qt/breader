// @vitest-environment jsdom
import { act, createElement, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FlowBook, PdfBook, PdfPages } from '../../books/types';
import type { ViewHandle } from './FlowView';

/* The sentence being read is lit on a PDF's drawn page, whichever of the page and the book's shape comes in first. */

const WORDS = ['The', 'rain', 'fell.'].map((text, i) => ({ text, x0: 40 + i * 50, x1: 80 + i * 50, y: 100, size: 10 }));
vi.mock('../../books/pdf/page', async (from) => ({ ...(await from<object>()), readPage: async () => ({ words: WORDS, turn: 0, mirrored: false, width: 300, height: 200 }) }));
const { PdfView } = await import('./PdfView');

/** Pages asked for and not come yet, by number: the first one gives the book its shape. */
let coming: Array<{ page: number; come: () => void }> = [];
const come = (which: (page: number) => boolean) => act(async () => {
  const now = coming.filter((c) => which(c.page));
  coming = coming.filter((c) => !which(c.page));
  for (const c of now) c.come();
  await new Promise((r) => setTimeout(r, 0));
});
const PAGE = {
  // Wider than it's tall: not the shape a page is taken to have until the book's is known.
  getViewport: ({ scale }: { scale: number }) => ({ width: 300 * scale, height: 200 * scale, transform: [1, 0, 0, 1, 0, 0] }),
  getOperatorList: async () => ({ fnArray: [], argsArray: [] }),
  render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
  cleanup: () => {},
};
const getPage = (page: number) => new Promise((done) => { coming.push({ page, come: () => done(PAGE) }); });

const block = { page: 3, words: 3, length: 14, pieces: [{ start: 0, page: 3, first: 0, count: 3 }] };
const BOOK = { kind: 'pdf', title: '', author: '', pages: 9, toc: [], words: 3, doc: { getPage } } as unknown as PdfBook;
const text = {
  kind: 'flow', words: 3, sections: [{ title: '', html: '<p>The rain fell.</p>', words: 3 }],
  pdf: { ...BOOK, places: [[block]], cuts: [], drawn: new Map(), plain: false } as PdfPages,
} as unknown as FlowBook & { pdf: PdfPages };

let root: Root;
const view = createRef<ViewHandle>();
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  HTMLCanvasElement.prototype.getContext = (() => ({
    drawImage: () => {},
    clearRect: () => {},
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
  })) as never;
  coming = [];
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(createElement(PdfView, {
    ref: view, book: BOOK, text, layout: 'pages', trim: false, turnStyle: 'wipe',
    start: { kind: 'pos', pos: { section: 0, block: 0, offset: 4 } }, onLocation: () => {}, onWidth: () => {},
  })));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const lit = () => document.querySelector('.is-sentence')!.getAttribute('d');
const read = () => view.current!.listen.show({ section: 0, block: 0, start: 0, end: 14, text: 'The rain fell.' }, 0, false);
const shape = (page: number) => page === 1;
const drawn = (page: number) => page === 4;

it('lights up when the book’s shape came first', async () => {
  await come(shape);
  await come(drawn);
  await come(drawn);
  read();
  expect(lit()).toMatch(/^M/);
});

it('lights up when the page was drawn first', async () => {
  await come(drawn);
  await come(drawn);
  await come(shape);
  read();
  expect(lit()).toMatch(/^M/);
});
