import { describe, expect, it } from 'vitest';
import { chunksOf } from './lines';
import { romanNumber, runningLines } from './running';
import { pageOf, set, type SetLine } from './typeset';

const WORDS = 'harbour lamp tide ferry oars rope keeper stairs supper gull heron tern wall loft net sand'.split(' ');
/** A page's own lines, no two pages' the same. */
const bodyOf = (page: number) => Array.from({ length: 7 }, (_, i) => `the ${WORDS[(page * 7 + i) % 16]} and the ${WORDS[(page * 3 + i * 5) % 16]} were quiet`);

/** What's left out of pages with these lines over and under the text. */
function leftOut(pages: Array<{ top?: SetLine[]; bottom?: SetLine[] }>): string[][] {
  const chunks = pages.map(({ top = [], bottom = [] }, page) => chunksOf(pageOf([...top, ...set(bodyOf(page), { y: 100 }), ...bottom])));
  const running = runningLines(chunks.map((own) => ({ height: 600, chunks: own })));
  return chunks.map((own) => own.filter((c) => running.has(c)).map((c) => c.text));
}
const over = (text: string, size = 10) => set([text], { y: 40, size });
const under = (text: string) => set([text], { y: 570 });

describe('running lines', () => {
  it('are page numbers that count up with the pages', () => {
    expect(leftOut([3, 4, 5, 6].map((n) => ({ bottom: under(String(n)) })))).toEqual([['3'], ['4'], ['5'], ['6']]);
    expect(leftOut(['iii', 'iv', 'v'].map((n) => ({ bottom: under(n) })))).toEqual([['iii'], ['iv'], ['v']]);
  });

  it('are never numbers that neither count up nor stand at one height', () => {
    const pages = [12, 90, 31, 7].map((n, i) => ({ bottom: set([String(n)], { y: 520 + i * 15 }) }));
    expect(leftOut(pages)).toEqual([[], [], [], []]);
  });

  it('are titles said page after page, and others at their height', () => {
    const tops = ['The Harbour', 'The Lamp', 'The Harbour', 'The Lamp', 'The Harbour', 'The Lamp', 'The Harbour', 'A Name Said Once'];
    expect(leftOut(tops.map((text) => ({ top: over(text) }))).flat()).toEqual(tops);
  });

  it('are never words said on two pages far apart', () => {
    const pages = Array.from({ length: 40 }, (_, n) => (n % 15 === 0 ? { top: over('The Lamp') } : {}));
    expect(leftOut(pages).flat()).toEqual([]);
  });

  it('are never a chapter’s big number over its name', () => {
    const chapter = (n: number) => ({ top: [...set([String(n)], { y: 30, size: 16 }), ...set([`Name ${'abc'[n - 1]}`], { y: 60, size: 16 })] });
    expect(leftOut([chapter(1), chapter(2), chapter(3)])).toEqual([[], [], []]);
    expect(leftOut([1, 2, 3].map((n) => ({ top: over(`Chapter ${n}`, 16) })))).toEqual([[], [], []]);
  });
});

describe('the book’s own words at the top of a page', () => {
  it('are big names with a number that counts up with the pages', () => {
    const names = ['Be patient', 'Speak kindly', 'Rest well', 'Give freely'];
    expect(leftOut(names.map((name, i) => ({ top: over(`${i + 1}. ${name}`, 16) }))).flat()).toEqual([]);
    expect(leftOut([1, 2, 3, 4].map((n) => ({ top: over(`Day ${n}`, 16) }))).flat()).toEqual([]);
  });

  it('are chapters’ names as small as the text, each said once', () => {
    const pages = Array.from({ length: 15 }, (_, n) => (n % 3 === 0 ? { top: over(`Chapter ${n / 3 + 1}`) } : {}));
    expect(leftOut(pages).flat()).toEqual([]);
    const said = Array.from({ length: 15 }, (_, n) => ({ top: over(`Chapter ${Math.floor(n / 3) + 1}`) }));
    expect(leftOut(said).flat()).toHaveLength(15);
  });

  it('are names said in the middle of pages too, as a play’s speakers are', () => {
    const middle = (text: string) => set([text], { y: 300 });
    const pages = Array.from({ length: 6 }, (_, n) => ({ top: over(n % 2 ? 'OPHELIA' : 'HAMLET'), bottom: [...middle(n % 2 ? 'HAMLET' : 'OPHELIA'), ...set(bodyOf(n + 20), { y: 320 })] }));
    expect(leftOut(pages).flat()).toEqual([]);
  });

  it('are lines the text goes right on from, though their numbers count up', () => {
    const pages = [4, 5, 6, 7].map((n) => ({ top: set([`${n} ${WORDS[n]} was the ${WORDS[n + 3]} of the ${WORDS[n + 6]}`], { y: 88 }) }));
    expect(leftOut(pages).flat()).toEqual([]);
  });
});

describe('the lines nearest a page’s edge', () => {
  it('are a big title with its page’s number at the other side', () => {
    const tops = [4, 5, 6, 7].map((n) => ({ top: [...over(`The ${WORDS[n]}`, 16), ...set([String(n)], { x: 330, y: 40, size: 16 })] }));
    expect(leftOut(tops).flat()).toHaveLength(8);
  });

  it('are a running title however big, said page after page', () => {
    const tops = Array.from({ length: 5 }, () => 'Chapter 3');
    expect(leftOut(tops.map((text) => ({ top: over(text, 16) }))).flat()).toEqual(tops);
  });

  it('stay under the book’s own words', () => {
    const pages: Array<{ top: SetLine[] }> = Array.from({ length: 6 }, () => ({ top: over('The Harbour') }));
    pages.push({ top: [...set(['a line of a letter'], { y: 24 }), ...over('that ends here')] });
    expect(leftOut(pages)[6]).toEqual([]);
  });
});

describe('roman numbers', () => {
  it('are read', () => {
    expect(['i', 'iv', 'IX', 'xviii', 'MCMXCIV'].map(romanNumber)).toEqual([1, 4, 9, 18, 1994]);
    expect(romanNumber('lamp')).toBeNull();
  });
});
