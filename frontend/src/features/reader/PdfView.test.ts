// @vitest-environment jsdom
import { act, createElement, createRef, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowBook, PdfBook, PdfPages } from '../../books/types';
import type { Loc, ViewHandle } from './FlowView';
import { PdfView } from './PdfView';

/** Pages are drawn when this says so: until then, each is still on its way. */
let drawNow: Array<() => void> = [];
const drawAll = async () => {
  await act(async () => {
    for (const done of drawNow.splice(0)) done();
    await new Promise((r) => setTimeout(r, 0));
  });
};

const viewport = () => ({ width: 300, height: 400, transform: [1, 0, 0, 1, 0, 0] });
const getPage = async () => {
  await new Promise<void>((done) => drawNow.push(done));
  return { getViewport: viewport, cleanup: () => {} };
};
const BOOK = { kind: 'pdf', title: 'Slow', author: '', pages: 10, toc: [], words: 3000, doc: { getPage } } as unknown as PdfBook;

let root: Root;
let last: Loc | null = null;
const view = createRef<ViewHandle>();
const press = (...turns: Array<1 | -1>) => act(async () => turns.forEach((dir) => view.current!.turn(dir)));

const show = (props: Partial<ComponentProps<typeof PdfView>>) => act(async () => root.render(createElement(PdfView, {
  ref: view, book: BOOK, layout: 'pages', trim: false, start: { kind: 'fraction', value: 0.3 }, turnStyle: 'wipe',
  onLocation: (l: Loc) => { last = l; }, onWidth: () => {}, ...props,
})));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  HTMLCanvasElement.prototype.getContext = () => null;
  drawNow = [];
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('turning a PDF’s pages', () => {
  it('waits for the next page to be drawn', async () => {
    await show({});
    expect(last?.page).toBe(3);
    await press(1);
    expect(last?.page).toBe(3);
    await drawAll();
    expect(last?.page).toBe(4);
  });

  it('counts every press, however slowly pages draw', async () => {
    await show({});
    await press(1, 1, 1);
    await drawAll();
    expect(last?.page).toBe(6);
    await press(-1);
    await press(-1);
    await drawAll();
    expect(last?.page).toBe(4);
  });

  it('stays when it’s turned back before the page came', async () => {
    await show({});
    await press(1, -1);
    await drawAll();
    expect(last?.page).toBe(3);
  });

  it('stops at the last page and the first', async () => {
    await show({});
    for (let i = 0; i < 9; i++) await press(1);
    await drawAll();
    expect(last?.page).toBe(9);
    for (let i = 0; i < 12; i++) await press(-1);
    await drawAll();
    expect(last?.page).toBe(0);
  });

  it('keeps the place in the text when it’s turned back before the page came', async () => {
    const block = (page: number) => ({ page, words: 3, length: 14, pieces: [{ start: 0, page, first: 0, count: 3 }] });
    const pdf = { ...BOOK, places: [[block(0), block(0), block(1)]], cuts: [], drawn: new Map(), plain: false } as PdfPages;
    const text = { kind: 'flow', words: 9, sections: [{ title: 'One', html: '<p>The rain fell.</p><p>The river ran.</p><p>The sun rose.</p>', words: 9 }], pdf } as unknown as FlowBook & { pdf: PdfPages };
    await show({ text, start: { kind: 'pos', pos: { section: 0, block: 1, offset: 4 } } });
    expect(last).toMatchObject({ page: 0, block: 1, offset: 4 });
    await press(1, -1);
    await drawAll();
    expect(last).toMatchObject({ page: 0, block: 1, offset: 4 });
    await press(1);
    await drawAll();
    expect(last).toMatchObject({ page: 1, block: 2, offset: 0 });
  });
});

describe('where a PDF opens again', () => {
  const block = (page: number, words: number) => ({ page, words, length: words * 5, pieces: words ? [{ start: 0, page, first: 0, count: words }] : [] });
  const pdf = { ...BOOK, places: [[block(1, 0), block(2, 0), block(4, 3)]], cuts: [], drawn: new Map(), plain: false } as PdfPages;
  const html = '<figure></figure><figure></figure><p>The rain fell.</p>';
  const text = { kind: 'flow', words: 3, sections: [{ title: 'One', html, words: 3 }], pdf } as unknown as FlowBook & { pdf: PdfPages };
  const openedAt = async (start: ComponentProps<typeof PdfView>['start']) => {
    await show({ text, start });
    return last?.page;
  };

  it('is the picture it was left at, though no words come before it', async () => {
    expect(await openedAt({ kind: 'pos', pos: { section: 0, block: 1, offset: 0 } })).toBe(2);
  });

  it('is its cover when it was never read', async () => {
    expect(await openedAt({ kind: 'pos', pos: { section: 0, block: 0, offset: 0 } })).toBe(0);
  });

  it('is its cover when all that’s known is that nothing was read', async () => {
    expect(await openedAt({ kind: 'fraction', value: 0 })).toBe(0);
  });
});

describe('a PDF’s sentences', () => {
  const NORWEGIAN = 'Den 3. mai regnet det. Hun ventet.';
  const FIRST = 'Den 3. mai regnet det. ';

  it('end as the book’s language ends them, wherever they’re asked for', async () => {
    const block = { page: 0, words: 7, length: NORWEGIAN.length, pieces: [{ start: 0, page: 0, first: 0, count: 7 }] };
    const pdf = { ...BOOK, places: [[block]], cuts: [], drawn: new Map(), plain: false } as PdfPages;
    const text = { kind: 'flow', words: 7, sections: [{ title: '', html: `<p>${NORWEGIAN}</p>`, words: 7 }], pdf } as unknown as FlowBook & { pdf: PdfPages };
    await show({ text, lang: () => 'no', start: { kind: 'pos', pos: { section: 0, block: 0, offset: 0 } } });
    const { listen } = view.current!;
    expect((await listen.from())[0].text).toBe(FIRST);
    expect((await listen.section(0))![0].text).toBe(FIRST);
    expect(listen.paragraphs!()[0].s.text).toBe(FIRST);
  });

  it('end so on a page with no text behind it too', async () => {
    const page = { getTextContent: async () => ({ items: [{ str: NORWEGIAN, hasEOL: false }] }), getViewport: viewport, cleanup: () => {} };
    const book = { ...BOOK, doc: { getPage: async () => page } } as unknown as PdfBook;
    await show({ book, lang: () => 'no' });
    const { listen } = view.current!;
    expect((await listen.from())[0].text).toBe(FIRST);
    expect((await listen.section(0))![0].text).toBe(FIRST);
  });
});
