import { describe, expect, it } from 'vitest';
import { chunksOf, columnsOf, usual, wordCount, type Line } from './lines';
import { pageOf, set, wordsOf, type SetLine } from './typeset';

/** A page's columns, each as its lines' texts. */
function columnsOn(lines: SetLine[]): string[][] {
  const page = pageOf(lines);
  return columnsOf(page.words, chunksOf(page)).map((column) => column.lines.map((l) => l.text));
}
function firstLine(lines: SetLine[]): Line {
  const page = pageOf(lines);
  return columnsOf(page.words, chunksOf(page))[0].lines[0];
}

const NARROW = ['the harbour was quiet', 'that year and nobody', 'could say why all the', 'boats had stopped or', 'who had lit the lamp'];
const OTHER = ['so the keeper went on', 'climbing up the stairs', 'as he had every night', 'with a book under his', 'arm and a cold supper'];

describe('a page’s lines', () => {
  it('are its words side by side, from the top, in whatever order they’re drawn', () => {
    const [first, second] = set(['the lamp was lit', 'and the tide came in']);
    expect(columnsOn([second, first])).toEqual([['the lamp was lit', 'and the tide came in']]);
  });

  it('take in a word drawn after the rest, and a small raised one', () => {
    const drawn: SetLine[] = [{ text: 'the lamp', x: 50, y: 60, size: 10 }, { text: 'was lit', x: 120, y: 60, size: 10 }, { text: 'never', x: 92.5, y: 60, size: 10, italic: true }];
    expect(columnsOn(drawn)).toEqual([['the lamp never was lit']]);
    expect(columnsOn([...set(['the lamp was lit']), { text: '3', x: 126, y: 56, size: 6 }])).toEqual([['the lamp was lit 3']]);
  });

  it('are as big and as bold as most of their letters', () => {
    const line = firstLine([{ text: 'Lamp:', x: 50, y: 60, size: 10, bold: true }, { text: 'a light that stands over the sea', x: 77.5, y: 60, size: 10 }]);
    expect(line).toMatchObject({ size: 10, bold: false, opensBold: true, lead: 25 });
    expect(firstLine(set(['the lamp'], { bold: true }))).toMatchObject({ bold: true, opensBold: false });
  });
});

describe('columns', () => {
  it('are read down one after the other', () => {
    expect(columnsOn([...set(NARROW), ...set(OTHER, { x: 210 })])).toEqual([NARROW, OTHER]);
  });

  it('end over a line that goes across them, and start again under it', () => {
    const across = set(['the whole of the harbour in one long line across the page'], { y: 130 });
    const lines = [...set(NARROW), ...set(OTHER, { x: 210 }), ...across, ...set(OTHER, { y: 160 }), ...set(NARROW, { y: 160, x: 210 })];
    expect(columnsOn(lines)).toEqual([NARROW, OTHER, [across[0].text], OTHER, NARROW]);
  });

  it('may be three', () => {
    const third = ['a third of the harbour', 'was under the water by', 'noon and the other two', 'would follow it before', 'the clock struck four'];
    expect(columnsOn([...set(NARROW), ...set(OTHER, { x: 180 }), ...set(third, { x: 310 })])).toEqual([NARROW, OTHER, third]);
  });

  it('aren’t a list’s numbers and its text', () => {
    const lines = NARROW.flatMap((text, i) => [{ text: `${i + 1}.`, x: 50, y: 60 + i * 12, size: 10 }, { text, x: 80, y: 60 + i * 12, size: 10 }]);
    expect(columnsOn(lines)).toHaveLength(1);
  });
});

describe('what isn’t a column', () => {
  it('is a list’s own short words', () => {
    const lines = NARROW.flatMap((text, i) => [{ text: `${i} a b`, x: 50, y: 60 + i * 12, size: 10 }, { text, x: 90, y: 60 + i * 12, size: 10 }]);
    expect(columnsOn(lines)).toHaveLength(1);
  });

  it('is wide spaces that line up in lines that mostly run across', () => {
    const across = 'the whole of the harbour in one long line across the page';
    const lines = NARROW.flatMap((text, i) => [
      { text, x: 50, y: 60 + i * 24, size: 10 }, { text: OTHER[i], x: 210, y: 60 + i * 24, size: 10 }, { text: across, x: 50, y: 72 + i * 24, size: 10 },
    ]);
    expect(columnsOn(lines)).toHaveLength(1);
  });
});

it('a line’s first word is as wide as all its styles', () => {
  const page = pageOf([{ text: 'un', x: 50, y: 60, size: 10 }, { text: 'lit lamps', x: 60, y: 60, size: 10, italic: true }]);
  page.words[1].glued = true;
  expect(chunksOf(page)[0]).toMatchObject({ text: 'unlit lamps', lead: 25 });
});

it('small words hung on others that hang on a line are lines of their own, never lost', () => {
  const opener = [{ text: 'Storm', x: 100, y: 100, size: 30 }, { text: 'Part', x: 190, y: 80, size: 16 }, { text: 'BOOK', x: 192, y: 68, size: 10 }];
  const page = pageOf(opener);
  const texts = columnsOf(page.words, chunksOf(page)).flatMap((c) => c.lines.map((line) => line.text));
  expect(texts).toEqual(['BOOK', 'Storm Part']);
});

describe('counting', () => {
  it('goes by letters where there are no spaces', () => {
    expect(wordCount('the lamp was lit')).toBe(4);
    expect(wordCount('灯台守は毎晩本を')).toBe(4);
  });

  it('finds the value with the most weight', () => {
    expect(usual([[10, 5], [10.1, 4], [12, 8]], 0.25)).toBe(10);
    expect(usual([], 1)).toBeNull();
  });
});

it('sets words as the tests say', () => {
  expect(wordsOf({ text: 'the lamp', x: 50, y: 60, size: 10 })).toMatchObject([{ x0: 50, x1: 65 }, { x0: 67.5, x1: 87.5 }]);
});
