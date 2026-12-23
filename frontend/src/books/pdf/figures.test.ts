import { describe, expect, it } from 'vitest';
import { figuresOn } from './figures';
import { chunksOf } from './lines';
import type { Box, PageRead } from './page';
import { pageOf, set, type SetLine } from './typeset';

const figures = (page: PageRead) => figuresOn(page, chunksOf(page));
const kinds = (page: PageRead) => figures(page).map((f) => f.kind);
const at = (x0: number, y0: number, x1: number, y1: number): Box => ({ x0, y0, x1, y1 });
const TEXT = set(['the harbour was quiet that year and nobody could|', 'say why the boats had stopped coming in with the|', 'tide.'], { y: 400 });

/** Rows of cells, at the same places across the page. */
const rows = (cells: string[][], xs = [50, 150, 250]): SetLine[] =>
  cells.flatMap((row, r) => row.map((text, c) => ({ text, x: xs[c], y: 60 + r * 14, size: 10 })));

describe('pictures', () => {
  it('are shown as the page has them, photos known from drawings', () => {
    expect(figures(pageOf(TEXT, { pictures: [at(100, 80, 300, 210)] }))).toEqual([{ kind: 'picture', box: at(100, 80, 300, 210), photo: true }]);
    const drawn = pageOf(TEXT, { shapes: [at(100, 80, 180, 150), at(185, 100, 260, 200)] });
    expect(figures(drawn)).toEqual([{ kind: 'picture', box: at(100, 80, 260, 200), photo: false }]);
  });

  it('take in the words that name their parts', () => {
    const labelled = pageOf([...TEXT, { text: 'mast', x: 150, y: 78, size: 8 }], { shapes: [at(100, 80, 260, 200)] });
    expect(figures(labelled)[0].box.y0).toBeLessThan(75);
  });

  it('never take in a paragraph’s last line, or a heading, right over them', () => {
    const under = [at(45, 432, 300, 560)];
    expect(figures(pageOf(TEXT, { pictures: under }))[0].box).toEqual(under[0]);
    const headed = [...TEXT, { text: 'The Lamp', x: 100, y: 438, size: 14 }];
    expect(figures(pageOf(headed, { pictures: [at(100, 448, 300, 580)] }))[0].box.y0).toBe(448);
  });

  it('take in a label of two lines', () => {
    const label = set(['oar and', 'rowlock'], { x: 150, y: 66, size: 8, leading: 10 });
    expect(figures(pageOf([...TEXT, ...label], { shapes: [at(100, 80, 260, 200)] }))[0].box.y0).toBeLessThan(72);
  });

  it('may be drawn with very many shapes', () => {
    const shapes = Array.from({ length: 150_000 }, (_, i) => at(60 + (i % 250), 100 + ((i * 7) % 200), 63 + (i % 250), 103 + ((i * 7) % 200)));
    expect(figures(pageOf(TEXT, { shapes }))[0].box).toEqual(at(60, 100, 312, 302));
  });

  it('aren’t specks, the page’s own background, or a frame around words to read', () => {
    expect(kinds(pageOf(TEXT, { shapes: [at(100, 80, 110, 90)] }))).toEqual([]);
    expect(kinds(pageOf(TEXT, { pictures: [at(0, 0, 400, 600)] }))).toEqual([]);
    expect(kinds(pageOf(TEXT, { shapes: [at(40, 380, 360, 430)] }))).toEqual([]);
  });
});

it('a picture behind the whole page is only its background, but for a page of nothing else', () => {
  const pictures = [at(0, 0, 400, 600)];
  expect(kinds(pageOf(set(['The Lamp', 'a story', 'by nobody']), { pictures }))).toEqual([]);
  expect(kinds(pageOf(set(['The Lamp']), { pictures }))).toEqual(['picture']);
});

describe('tables', () => {
  it('are rows of cells that line up', () => {
    const page = pageOf([...rows([['Boat', 'Oars', 'Year'], ['Heron', '4', '1911'], ['Tern', '2', '1920'], ['Gull', '6', '1932']]), ...TEXT]);
    expect(kinds(page)).toEqual(['table']);
  });

  it('may be told by the lines ruled over and under them', () => {
    const rules = [50, 66, 96].map((y) => at(50, y, 300, y + 0.5));
    expect(kinds(pageOf([...rows([['Boat', 'Oars'], ['Heron', '4'], ['Tern', '2']]), ...TEXT], { shapes: rules }))).toEqual(['table']);
  });

  it('may be of two rows between ruled lines, though never on a scan', () => {
    const two = [...rows([['Boat', 'Oars'], ['Heron', '4']]), ...TEXT];
    const shapes = [50, 66, 82].map((y) => at(50, y, 300, y + 0.5));
    expect(kinds(pageOf(two, { shapes }))).toEqual(['table']);
    expect(kinds(pageOf(two))).toEqual([]);
    expect(kinds(pageOf(two, { shapes, scanned: true }))).toEqual([]);
    const pictures = [at(60, 52, 290, 80)];
    expect(kinds(pageOf(two, { shapes, pictures, scanned: true }))).toEqual(['picture']);
  });

  it('aren’t a contents page, an index, or a list with its numbers set apart', () => {
    expect(kinds(pageOf(rows([['The Harbour', '3'], ['The Lamp', '21'], ['The Tide', '40'], ['The Ferry', '66']], [50, 330])))).toEqual([]);
    expect(kinds(pageOf(rows([['lamp, 12', 'oar, 4'], ['mast, 9', 'pier, 30'], ['net, 7', 'quay, 8'], ['rope, 2', 'sail, 5']], [50, 200])))).toEqual([]);
    expect(kinds(pageOf(rows([['1.', 'Count the oars'], ['2.', 'Light the lamp'], ['3.', 'Wait for it'], ['4.', 'Go home']], [50, 80])))).toEqual([]);
  });

  it('are never looked for on a scan, whose gaps say nothing', () => {
    const cells = rows([['Boat', 'Oars', 'Year'], ['Heron', '4', '1911'], ['Tern', '2', '1920'], ['Gull', '6', '1932']]);
    expect(kinds(pageOf([...cells, ...TEXT], { scanned: true }))).toEqual([]);
  });
});

describe('formulas', () => {
  const formula: SetLine = { text: 'E = mc', x: 170, y: 300, size: 10, math: true };

  it('are set on lines of their own, their number with them', () => {
    const [found] = figures(pageOf([formula, { text: '(3.1)', x: 325, y: 300, size: 10 }, ...TEXT]));
    expect(found.kind).toBe('formula');
    expect(found.box.x1).toBe(350);
  });

  it('aren’t the letters in a line of words', () => {
    const inLine = [{ ...formula, x: 160 }, { text: 'and the harbour was quiet that year and nobody', x: 50, y: 312, size: 10 }];
    expect(kinds(pageOf([...inLine, ...TEXT]))).toEqual([]);
  });
});
