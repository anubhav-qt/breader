// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { FlowBook } from '../../books/types';
import { inOrder, isParagraph, lineAt, paragraphsIn, parseSection, printOfSection, sentenceOf, stillThere } from './sections';

const HTML =
  '<h1>One</h1><p>The rain fell. The river rose.</p><figure><img data-cut="0" alt="Picture"><figcaption>A bridge.</figcaption></figure>' +
  '<p>* * *</p><p>Then it stopped.</p><aside data-quiet><p>1 A note nobody reads aloud.</p></aside>';
const BOOK = { sections: [{ title: 'One', html: HTML, words: 20 }] } as unknown as FlowBook;
const { blocks, pics } = parseSection(BOOK, 0)!;
const said = (list: ReturnType<typeof inOrder>) => list.map((s) => (s.pic === undefined ? s.text.trim() : `picture ${s.pic}`));

describe('a chapter’s sentences', () => {
  it('come in order, with a stop at each picture and no footnotes or breaks', () => {
    expect(said(inOrder(0, blocks, pics))).toEqual(['One', 'The rain fell.', 'The river rose.', 'picture 0', 'A bridge.', 'Then it stopped.']);
  });

  it('have the footnotes when they’re looked for', () => {
    expect(said(inOrder(0, blocks, pics, { notes: true })).pop()).toBe('1 A note nobody reads aloud.');
  });

  it('start partway into a paragraph', () => {
    expect(said(inOrder(0, blocks, pics, { block: 1, offset: 15 }))[0]).toBe('The river rose.');
  });

  it('are numbered by paragraph: no headings, breaks or footnotes', () => {
    expect(paragraphsIn(0, blocks).map(({ n, s }) => [n, s.text.trim()])).toEqual([[1, 'The rain fell.'], [2, 'A bridge.'], [3, 'Then it stopped.']]);
    expect(blocks.filter(isParagraph)).toHaveLength(3);
  });

  it('are found by a character in them, the last one past the end', () => {
    expect(sentenceOf(0, 1, blocks[1], 3)?.text.trim()).toBe('The rain fell.');
    expect(sentenceOf(0, 1, blocks[1], 999)?.text.trim()).toBe('The river rose.');
  });

  it('give the card a line of real text, not a heading', () => {
    expect(lineAt(blocks, 0, 0)).toBe('The rain fell.');
  });

  it('are none for a chapter the book hasn’t got', () => {
    expect(parseSection(BOOK, 4)).toBeNull();
    expect(printOfSection(BOOK, 4)).toBeNull();
    expect(printOfSection(BOOK, 0)).toMatch(/^\d+:[0-9a-f]{8}$/);
  });
  it('are carried on from only where they still are', () => {
    const [, rain] = inOrder(0, blocks, pics);
    const book: FlowBook = { ...BOOK, kind: 'flow' };
    expect(stillThere(book, rain)).toBe(true);
    expect(stillThere(book, { ...rain, block: 4 })).toBe(false);
    expect(stillThere(book, { ...rain, section: 12 })).toBe(false);
  });
});
