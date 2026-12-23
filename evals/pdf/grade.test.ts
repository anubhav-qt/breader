import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PdfText } from '../../frontend/src/books/pdf/book.ts';
import type { BlockPlace } from '../../frontend/src/books/pdf/places.ts';
import {
  checkBlocks,
  checkExpect,
  checkRoundTrip,
  compareLists,
  grade,
  readingOf,
  type Case,
  type Expect,
} from './grade.ts';
import { flipped, type Results } from './run.ts';

/* A book made by hand, with one of everything a case can ask about. */

const ONE = [
  '<h1>The Lamp</h1>',
  '<p>A <b>bold</b> and <i>slanted</i> start.<sup data-mark="1"></sup></p>',
  '<ul><li>A point</li></ul>',
  '<p data-item>2. Another point</p>',
  '<blockquote><p>Quoted words.</p></blockquote>',
  '<pre>x = 1</pre>',
  '<figure><img data-cut="0" alt="Table"><figcaption>Table 1.</figcaption></figure>',
  '<figure><img data-cut="1" alt="Picture"></figure>',
  '<p>H<sub>2</sub>O is <code>water</code>, the 4<sup>th</sup>.</p>',
  '<aside data-quiet><p id="n">1 The note.</p></aside>',
].join('');
const TWO = '<h1>The Oil</h1><p>Last words.</p>';

/** How many characters each of those blocks has. */
const LENGTHS = [
  ['The Lamp', 'A bold and slanted start.', 'A point', '2. Another point', 'Quoted words.', 'x = 1', 'Table 1.', '', 'H2O is water, the 4th.', '1 The note.'],
  ['The Oil', 'Last words.'],
].map((section) => section.map((text) => text.length));

const piece = (page: number, start = 0) => ({ page, start, first: 0, count: 1 });

function placesOf(): BlockPlace[][] {
  return LENGTHS.map((section, s) => section.map((length) => {
    const pieces = length ? [piece(s)] : [];
    return { page: s, pieces, words: 1, length };
  }));
}

function book(over: Partial<PdfText> = {}): PdfText {
  return {
    sections: [{ title: 'The Lamp', html: ONE, words: 30 }, { title: 'The Oil', html: TWO, words: 4 }],
    toc: [{ title: 'The Lamp', section: 0, level: 0 }, { title: 'Filling it', section: 1, level: 1 }],
    words: 34,
    places: placesOf(),
    cuts: [],
    readable: true,
    plain: true,
    ...over,
  };
}

const PARAGRAPHS = ['A bold and slanted start.', 'Quoted words.', 'H2O is water, the 4th.', 'Last words.'];

/** For each thing a case can ask: one answer that is right for the book above, and one that is wrong. */
const CHECKS: Array<[name: string, right: Expect, wrong: Expect, says: string]> = [
  ['paragraphs', { paragraphs: PARAGRAPHS }, { paragraphs: PARAGRAPHS.slice(1) }, 'paragraphs:'],
  ['paragraphsInclude', { paragraphsInclude: ['Last words.'] }, { paragraphsInclude: ['Lost words.'] }, 'paragraph not found'],
  ['quotes', { quotes: ['Quoted words.'] }, { quotes: [] }, 'quotes:'],
  ['headings', { headings: ['The Lamp', 'The Oil'] }, { headings: ['The Lamp'] }, 'headings:'],
  ['items', { items: ['A point', '2. Another point'] }, { items: ['A point'] }, 'items:'],
  ['notes', { notes: ['1 The note.'] }, { notes: ['2 The note.'] }, 'notes:'],
  ['marks', { marks: ['1'] }, { marks: ['1', '2'] }, 'marks:'],
  ['code', { code: ['x = 1'] }, { code: ['x = 2'] }, 'code:'],
  ['figure count', { figures: { count: 2 } }, { figures: { count: 1 } }, 'figures: wanted 1, got 2'],
  ['captions', { figures: { count: 2, captions: ['Table 1.'] } }, { figures: { count: 2, captions: ['Table 2.'] } }, 'captions:'],
  ['chapters', { chapters: ['The Lamp', 'The Oil'] }, { chapters: ['The Lamp'] }, 'chapters:'],
  ['toc', { toc: [['The Lamp', 0], ['Filling it', 1]] }, { toc: [['The Lamp', 0], ['Filling it', 0]] }, 'toc:'],
  ['never', { never: ['Page 3'] }, { never: ['note'] }, '"note" must not be in the text'],
  ['never in a chapter’s name', { never: ['Wick'] }, { never: ['Oil'] }, '"Oil" must not be in the text'],
  ['never in the contents', { never: ['Emptying'] }, { never: ['Filling'] }, '"Filling" must not be in the text'],
  ['readable', { readable: true }, { readable: false }, 'readable: wanted false, got true'],
  ['plain', { plain: true }, { plain: false }, 'plain: wanted false, got true'],
  ['dir', { dir: 'ltr' }, { dir: 'rtl' }, 'dir: wanted rtl, got ltr'],
  ['bold', { styles: { b: ['bold'] } }, { styles: { b: [] } }, '<b>:'],
  ['italic', { styles: { i: ['slanted'] } }, { styles: { i: ['start'] } }, '<i>:'],
  ['code in a line', { styles: { code: ['water'] } }, { styles: { code: ['oil'] } }, '<code>:'],
  // A footnote's mark is a <sup> too, and isn't one of these.
  ['raised', { styles: { sup: ['th'] } }, { styles: { sup: ['', 'th'] } }, '<sup>:'],
  ['lowered', { styles: { sub: ['2'] } }, { styles: { sub: ['3'] } }, '<sub>:'],
];

describe('what a case asks for', () => {
  const read = readingOf(book());

  it.each(CHECKS)('%s', (_name, right, wrong, says) => {
    expect(checkExpect(right, read)).toEqual([]);
    const fails = checkExpect(wrong, read);
    expect(fails).toHaveLength(1);
    expect(fails[0]).toContain(says);
  });

  it('reads right to left when the letters do', () => {
    const hebrew = book({ sections: [{ title: 'א', html: '<p>ויהי ערב ויהי בקר יום אחד</p>', words: 6 }], words: 6 });
    expect(readingOf(hebrew).dir).toBe('rtl');
  });

  it('fails on a name nothing checks, which would else pass', () => {
    const wrong = { paragraph: [], styles: { bold: [] }, figures: { count: 2, caption: [] } } as unknown as Expect;
    expect(checkExpect(wrong, read)).toEqual([
      'the case asks about "paragraph", which nothing checks',
      'the case asks about "styles.bold", which nothing checks',
      'the case asks about "figures.caption", which nothing checks',
    ]);
  });

  it('leaves alone what a case says nothing about', () => {
    expect(checkExpect({}, read)).toEqual([]);
  });
});

describe('a difference between lists', () => {
  it('is nothing for the same ones', () => {
    expect(compareLists('x', ['a', 'b'], ['a', 'b'])).toEqual([]);
    expect(compareLists('x', [], [])).toEqual([]);
  });

  it('names the first that is missing, extra or different', () => {
    expect(compareLists('x', ['a', 'b'], ['a'])).toEqual(['x: wanted 2, got 1; no. 2 is missing: "b"']);
    expect(compareLists('x', ['a'], ['a', 'b'])).toEqual(['x: wanted 1, got 2; no. 2 is extra: "b"']);
    expect(compareLists('x', ['a', 'bc'], ['a', 'bd'])).toEqual(['x: wanted 2, got 2; no. 2 wanted "bc" got "bd"']);
  });

  it('shows a long text round where it differs', () => {
    const long = 'word '.repeat(40);
    const [fail] = compareLists('x', [`${long}right`], [`${long}wrong`]);
    expect(fail).toContain('…');
    expect(fail).toContain('right');
    expect(fail).toContain('wrong');
    expect(fail.length).toBeLessThan(200);
  });
});

describe('the reader’s blocks and the places', () => {
  const read = readingOf(book());

  it('agree for the book above', () => {
    expect(checkBlocks(placesOf(), read)).toEqual([]);
  });

  it('fail on a block with no place', () => {
    const places = placesOf();
    places[0].pop();
    expect(checkBlocks(places, read)).toEqual(['chapter 1: the reader cuts 10 blocks, there are 9 places']);
  });

  it('fail on a place that counts its block’s characters wrong', () => {
    const places = placesOf();
    places[1][1].length += 1;
    expect(checkBlocks(places, read)).toEqual(['chapter 2 block 2: the reader counts 11 characters, its place 12']);
  });

  it('fail on a chapter with places and no words', () => {
    const places = [...placesOf(), []];
    expect(checkBlocks(places, read)).toEqual(['chapters: 2 written, 3 with places']);
  });
});

/** The second block says it starts on the first page, but its words are all on the next, from its tenth letter. */
function lose(places: BlockPlace[][]) {
  places[0][1].pieces = [piece(1, 10)];
}

describe('a place kept by its page', () => {
  it('comes back as itself, over a page’s end too', () => {
    const places = placesOf();
    places[0][1].pieces = [piece(0), piece(1, 10)];
    expect(checkRoundTrip(places)).toEqual([]);
  });

  it('fails when it comes back somewhere else', () => {
    const places = placesOf();
    lose(places);
    const fails = checkRoundTrip(places);
    expect(fails).toHaveLength(1);
    expect(fails[0]).toMatch(/^places: \d+ don't come back, first 0\/1\/0 came back as /);
  });
});

describe('grading a book', () => {
  it('passes a sound one and gathers every failure of a bad one', () => {
    expect(grade({ paragraphs: PARAGRAPHS }, book())).toEqual([]);
    const places = placesOf();
    places[0].pop();
    lose(places);
    const fails = grade({ readable: false }, book({ places }));
    expect(fails.map((f) => f.split(':')[0])).toEqual(['readable', 'chapter 1', 'places']);
  });
});

describe('the golden set', () => {
  const { cases } = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8')) as { cases: Case[] };

  it('has each case once, its PDF beside it', () => {
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    for (const c of cases) expect(existsSync(new URL(c.file, import.meta.url)), c.id).toBe(true);
  });

  it('asks only for what is checked', () => {
    const read = readingOf(book());
    for (const c of cases) {
      const unchecked = checkExpect(c.expect, read).filter((f) => f.includes('which nothing checks'));
      expect(unchecked, c.id).toEqual([]);
    }
  });
});

describe('regressions', () => {
  const results = (passes: Array<[string, boolean]>): Results => ({
    when: '', commit: '', score: 0, cases: passes.map(([id, pass]) => ({ id, pass, fails: [], ms: 0 })),
  });

  it('are the cases that passed before and fail now', () => {
    const before = results([['a', true], ['b', false], ['c', true]]);
    expect(flipped(before, results([['a', false], ['b', false], ['c', true]]))).toEqual(['a']);
    // Still failing, newly passing, or new: none of them was lost.
    expect(flipped(before, results([['b', true], ['d', false]]))).toEqual([]);
  });
});
