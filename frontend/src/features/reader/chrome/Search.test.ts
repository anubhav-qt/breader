// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowBook } from '../../../books/types';
import type { Chapter } from '../chapters';
import type { Loc } from '../FlowView';
import { ContentsList } from '../Panels';
import { fold, type Block, type Found } from '../search';
import { ContentsSearch, SearchPanel, type BookSearch } from './Search';

/* The reader's search: in its own drop on a wide screen, and in Contents on a small one, over the chapters. */

const LINES = ['A hare met a hatter.', 'The hatter sang.', 'Rain fell on the river.'];
const CHAPTERS = LINES.map((_, i) => ({ title: `Part ${i + 1}`, section: i })) as Chapter[];
const blocks: Block[] = LINES.map((text, i) => ({ section: i, block: 0, text, ...fold(text), f: i / 3, span: 1 / 3 }));

let root: Root;
let box: HTMLElement;
let book: FlowBook;
/** The book's words once `come` is called; `heard` is told how far the reading has got. */
let come: () => void;
let heard: ((done: number, of: number) => void) | undefined;
const read = vi.fn<BookSearch['read']>();
const onGo = vi.fn<(f: Found) => void>();
let touch = false;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: touch }));
  touch = false;
  // Each test's own: the words looked for are kept for as long as the same book is open.
  book = { kind: 'flow' } as FlowBook;
  read.mockReset();
  onGo.mockReset();
  read.mockImplementation((onRead) => {
    heard = onRead;
    return new Promise((done) => { come = () => done(blocks); });
  });
  box = document.body.appendChild(document.createElement('div'));
  box.scrollTo = vi.fn<() => void>();
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const search: BookSearch = { chapters: CHAPTERS, read, onGo };
const openContents = () => act(async () => root.render(createElement(ContentsSearch, { book, search, children: createElement('ol', null, 'The chapters') })));
const openSearch = () => act(async () => root.render(createElement(SearchPanel, { book, search })));
const close = () => act(async () => root.render(null));
const readIn = () => act(async () => come());

const field = () => box.querySelector('input')!;
const status = () => box.querySelector('[role="status"]')!.textContent;
const chaptersShown = () => box.querySelector('ol') !== null;
const places = () => [...box.querySelectorAll<HTMLElement>('.fd-item')];
const matches = () => places().map((p) => p.querySelector('b')!.textContent);
const tapField = () => act(async () => { field().focus(); field().click(); });
const press = (key: string) => act(async () => { field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
const cross = () => box.querySelector<HTMLElement>('[aria-label="Clear"]');
/** Whether the words in the field are picked whole, so typing takes their place. */
const picked = () => field().value !== '' && field().selectionStart === 0 && field().selectionEnd === field().value.length;

async function type(words: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), words);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('in Contents', () => {
  it('opens on the chapters, takes no focus, and reads nothing until the field is tapped', async () => {
    await openContents();
    expect(chaptersShown()).toBe(true);
    expect(document.activeElement).not.toBe(field());
    expect(read).not.toHaveBeenCalled();
    await tapField();
    expect(read).toHaveBeenCalledTimes(1);
    expect(chaptersShown()).toBe(true);
  });

  it('shows the places found where the chapters were, from two letters on', async () => {
    await openContents();
    await tapField();
    await readIn();
    for (const words of ['', 'h', ' h ', '   ']) {
      await type(words);
      expect(chaptersShown()).toBe(true);
      expect(status()).toBe('');
    }
    expect(box.scrollTo).not.toHaveBeenCalled();
    await type(' HATTER ');
    expect(chaptersShown()).toBe(false);
    expect(matches()).toEqual(['hatter', 'hatter']);
    expect(status()).toBe('2 places');
    expect(box.scrollTo).toHaveBeenLastCalledWith(0, 0);
    await type('hare');
    expect(status()).toBe('1 place');
    expect(box.scrollTo).toHaveBeenCalledTimes(2);
    await type('.*[(');
    expect(status()).toBe('No match');
    expect(chaptersShown()).toBe(false);
  });

  it('says how far the reading has got, and finds the words once it’s in', async () => {
    await openContents();
    await tapField();
    await type('hatter');
    await act(async () => heard!(1, 3));
    expect(status()).toBe('Reading the book… 33%');
    expect(chaptersShown()).toBe(false);
    await readIn();
    expect(status()).toBe('2 places');
  });

  it('brings the chapters back at the cross, which goes, with the field still in use', async () => {
    await openContents();
    expect(cross()).toBeNull();
    await tapField();
    await readIn();
    await type('hatter');
    field().blur();
    await act(async () => cross()!.click());
    expect(chaptersShown()).toBe(true);
    expect(field().value).toBe('');
    expect(cross()).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it('keeps the words for next time, and still opens on the chapters until the field is tapped', async () => {
    await openContents();
    await tapField();
    await readIn();
    await type('hatter');
    await close();
    await openContents();
    expect(field().value).toBe('hatter');
    expect(chaptersShown()).toBe(true);
    expect(status()).toBe('');

    await tapField();
    await readIn();
    expect(picked()).toBe(true);
    expect(matches()).toEqual(['hatter', 'hatter']);
    // A second tap puts the cursor where it lands, to mend a letter.
    field().setSelectionRange(3, 3);
    await tapField();
    expect(picked()).toBe(false);
  });

  it('opens on the chapter being read, and comes back to it', async () => {
    const middled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { middled.push(this.textContent!); };
    const sections = CHAPTERS.map((c) => ({ ...c, html: '', words: 10 }));
    book = { kind: 'flow', title: 'The River', toc: [], sections } as unknown as FlowBook;
    const loc = { section: 1, progress: 0.4, bookWordsLeft: 10, sectionWordsLeft: 5 } as Loc;
    const draw = () => act(async () => {
      const list = createElement(ContentsList, { book, loc, canRemove: false, onGo: () => {}, onRemove: () => {} });
      root.render(createElement(ContentsSearch, { book, search, children: list }));
    });
    await draw();
    // Drawn anew while it's open, it stays where the reader scrolled it.
    await draw();
    expect(middled).toHaveLength(1);
    await tapField();
    await readIn();
    await type('hatter');
    await act(async () => cross()!.click());
    expect(middled).toHaveLength(2);
    expect(middled[1]).toMatch(/^Part 2/);
  });

  it('never picks words typed since it was tapped, or since the cross', async () => {
    await openContents();
    await tapField();
    await type('hatter');
    field().setSelectionRange(6, 6);
    await tapField();
    expect(picked()).toBe(false);
    await close();
    await openContents();
    // Come to by Tab, so typed in before the first click.
    await act(async () => field().focus());
    await type('hare');
    field().setSelectionRange(2, 2);
    await tapField();
    expect(picked()).toBe(false);
    await close();
    await openContents();
    await act(async () => cross()!.click());
    await type('hare');
    field().setSelectionRange(6, 6);
    await tapField();
    expect(picked()).toBe(false);
  });

  it('goes to the first place at Enter, to the one tapped, and nowhere with none', async () => {
    await openContents();
    await tapField();
    await readIn();
    await type('zz');
    await press('Enter');
    expect(onGo).not.toHaveBeenCalled();
    await type('hatter');
    await press('Enter');
    expect(onGo.mock.lastCall![0].s.section).toBe(0);
    await act(async () => places()[1].click());
    expect(onGo.mock.lastCall![0].s.section).toBe(1);
  });

  it('starts with no words in another book', async () => {
    await openContents();
    await tapField();
    await type('hatter');
    await close();
    book = { kind: 'flow' } as FlowBook;
    await openContents();
    expect(field().value).toBe('');
  });
});

describe('in a drop of its own', () => {
  it('reads the book at once and takes the focus', async () => {
    await openSearch();
    expect(read).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(field());
    expect(status()).toBe('Reading the book… 0%');
    await readIn();
    expect(status()).toBe('');
  });

  it('opens on last time’s places, whole words picked on a touch screen, and the keyboard waits there', async () => {
    touch = true;
    await openSearch();
    expect(document.activeElement).toBe(field());
    await readIn();
    await type('hatter');
    await close();
    await openSearch();
    await readIn();
    expect(picked()).toBe(true);
    expect(matches()).toEqual(['hatter', 'hatter']);
  });
});
