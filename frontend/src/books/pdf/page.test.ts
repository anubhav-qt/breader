import type { PDFPageProxy } from 'pdfjs-dist';
import { describe, expect, it } from 'vitest';
import { asPrinted, readPage } from './page';

/* A page's drawing steps by hand, by pdf.js's own numbers. Letters are half as wide as they're tall. */

type Step = [number, unknown[]];

const FONTS: Record<string, object> = {
  plain: { name: 'Times' }, bold: { name: 'Times-Bold' }, slanted: { name: 'Times-Italic' }, code: { name: 'Courier' }, down: { name: 'Mincho', vertical: true },
};
const WIDTH = 400;
const HEIGHT = 600;

const glyphs = (text: string) => [...text].map((unicode) => ({ unicode, width: 500, isSpace: unicode === ' ' }));

/** Words at a place counted from the page's top left. A number among them is a gap, as pdf.js gives them: a thousandth of the size, to the left. */
function show(parts: Array<string | number>, { x = 50, y = 100, size = 10, font = 'plain' } = {}): Step[] {
  const drawn = parts.flatMap((part): unknown[] => (typeof part === 'number' ? [part] : glyphs(part)));
  return [[31, []], [37, [font, size]], [42, [1, 0, 0, 1, x, HEIGHT - y]], [44, [drawn]]];
}

/** A box, from its lower left corner as a PDF counts. */
const box = (x: number, y: number, width: number, height: number): Step => [91, [[19], [x, y, width, height]]];

function read(steps: Step[]) {
  const fontsIn = new Set<string>();
  const page = {
    getViewport: () => ({ width: WIDTH, height: HEIGHT, transform: [1, 0, 0, -1, 0, HEIGHT] }),
    getOperatorList: async () => ({ fnArray: steps.map(([fn]) => fn), argsArray: steps.map(([, args]) => args) }),
    commonObjs: {
      // As pdf.js has them: a font comes in its own time, and asked for before that, it throws.
      get: (name: string, onceIn?: (font: object) => void) => {
        if (onceIn) {
          setTimeout(() => { fontsIn.add(name); onceIn(FONTS[name]); }, 0);
          return null;
        }
        if (!fontsIn.has(name)) throw new Error(`Requesting object that isn't resolved yet ${name}.`);
        return FONTS[name];
      },
    },
  };
  return readPage(page as unknown as PDFPageProxy);
}
const wordsOn = async (steps: Step[]) => (await read(steps)).words.map((w) => w.text);

describe('a page’s words', () => {
  it('are parted by spaces, and by gaps as wide as one', async () => {
    expect(await wordsOn(show(['the lamp', -300, 'was lit']))).toEqual(['the', 'lamp', 'was', 'lit']);
    expect(await wordsOn(show(['the', -20, 'lamp']))).toEqual(['thelamp']);
  });

  it('keep their stops, though a justified line leaves a gap before them', async () => {
    expect(await wordsOn(show(['lamp', -120, ', and']))).toEqual(['lamp,', 'and']);
    expect(await wordsOn(show(['keeper', -120, '’s']))).toEqual(['keeper’s']);
  });

  it('are parted by a thin gap after a stop, and by a hair after a sentence', async () => {
    expect(await wordsOn(show(['lamp,', -45, 'Ann']))).toEqual(['lamp,', 'Ann']);
    expect(await wordsOn(show(['lamp', -45, 'Ann']))).toEqual(['lampAnn']);
    expect(await wordsOn(show(['lamp.', -20, 'Ann']))).toEqual(['lamp.', 'Ann']);
    expect(await wordsOn(show(['U.', -20, 'S.']))).toEqual(['U.S.']);
  });

  it('are parted by a space with no name, where there’s no other', async () => {
    const thin = { unicode: '\u0001', width: 260, isSpace: false };
    const drawn = (...parts: Array<string | typeof thin>): Step[] => {
      const steps = show([]);
      steps[3] = [44, [parts.flatMap((part): unknown[] => (typeof part === 'string' ? glyphs(part) : [part]))]];
      return steps;
    };
    const named = await read(drawn('등대', thin, '저녁', thin, '바다'));
    expect(named.words.map((w) => w.text)).toEqual(['등대', '저녁', '바다']);
    expect(named.unknown).toBe(0);
    expect((await read(drawn('등대 저녁', thin, '바다'))).unknown).toBeGreaterThan(0);
    expect((await read(drawn('등대', { ...thin, width: 500 }, '저녁'))).unknown).toBeGreaterThan(0);
    expect((await read(drawn('등대저녁바다등대저녁바다', thin, '길'))).unknown).toBeGreaterThan(0);
  });

  it('are never parted by a dot drawn back over a letter', async () => {
    const [set, font, at] = show([]);
    const over = { unicode: '\u0902', width: 0, isSpace: false };
    const steps: Step[] = [set, font, at, [44, [[...glyphs('क'), 248, over]]], [42, [1, 0, 0, 1, 55, 500]], [44, [glyphs('धे')]]];
    expect(await wordsOn(steps)).toEqual(['कंधे']);
  });

  it('are in the order they’re read, in Hindi drawn as a Mac draws it', async () => {
    expect(await wordsOn(show(['यह \u093fकताब']))).toEqual(['यह', 'किताब']);
    expect(await wordsOn(show(['धर्म किताब']))).toEqual(['धर्म', 'किताब']);
  });

  it('are whole in small capitals', async () => {
    const { words } = await read([...show(['T']), ...show(['HE'], { x: 55, size: 8 })]);
    expect(words.map((w) => [w.text, w.size])).toEqual([['THE', 10]]);
  });

  it('are whole where letters are set wide apart', async () => {
    const apart = (word: string) => [...word].flatMap((letter) => [letter, -250]);
    expect(await wordsOn(show([...apart('CHAPTER'), -400, ...apart('ONE')]))).toEqual(['CHAPTER', 'ONE']);
  });

  it('say where they stand, and how they’re set', async () => {
    const { words } = await read([...show(['lamp ']), ...show(['lit'], { x: 80, font: 'bold' }), ...show(['twice'], { x: 110, font: 'slanted' }), ...show(['now'], { x: 150, font: 'code' })]);
    expect(words[0]).toMatchObject({ x0: 50, x1: 70, y: 100, size: 10, bold: false, italic: false, mono: false });
    expect(words.map((w) => [w.bold, w.italic, w.mono])).toEqual([[false, false, false], [true, false, false], [false, true, false], [false, false, true]]);
  });

  it('are one word in two styles, glued', async () => {
    const { words } = await read([...show(['un']), ...show(['lit'], { x: 60, font: 'slanted' })]);
    expect(words.map((w) => [w.text, w.glued])).toEqual([['un', false], ['lit', true]]);
  });

  it('are read once when drawn twice to look bold', async () => {
    expect(await wordsOn([...show(['lamp']), ...show(['lamp'], { x: 50.3 })])).toEqual(['lamp']);
    expect(await wordsOn([...show(['lamp']), ...show(['lamp'], { x: 80 })])).toEqual(['lamp', 'lamp']);
  });

  it('are plain letters, and a mark where the font tells none', async () => {
    expect(await wordsOn(show(['ﬁre']))).toEqual(['fire']);
    expect(await wordsOn(show(['la\u0000p']))).toEqual(['la\ufffdp']);
  });

  it('keep two marks drawn as one sign on their letter, with no space from it', async () => {
    // Shadda and fatha as one: named with a space under them, or with a bare line.
    expect(await wordsOn(show(['ab\ufc60c']))).toEqual(['ab\u064e\u0651c']);
    expect(await wordsOn(show(['ab\ufcf2c']))).toEqual(['ab\u064e\u0651c']);
  });

  it('count a letter named as one no one writes there as unknown', async () => {
    expect((await read(show(['सKहा6न']))).unknown).toBeCloseTo(2 / 6);
    expect((await read(show(['१० 10वीं ₹350 (घर) MP में']))).unknown).toBe(0);
  });

  it('leave out the dots that lead across a contents page as a word of their own', async () => {
    expect(await wordsOn(show(['Lamp........12']))).toEqual(['Lamp', '........', '12']);
    expect(await wordsOn(show(['us....We']))).toEqual(['us....We']);
  });

  it('leave out those outside the page, up its side, and unseen', async () => {
    const side: Step[] = [[31, []], [37, ['plain', 10]], [42, [0, 1, -1, 0, 20, 200]], [44, [glyphs('stamp')]]];
    const unseen: Step[] = [[38, [3]], ...show(['ghost'], { y: 200 }), [38, [0]]];
    expect(await wordsOn([...show(['the lamp was lit']), ...show(['cut'], { x: 900 }), ...side, ...unseen])).toEqual(['the', 'lamp', 'was', 'lit']);
  });

  it('are the unseen ones on a scan', async () => {
    const page = await read([[38, [3]], ...show(['the lamp'], { font: 'bold' })]);
    expect(page.scanned).toBe(true);
    expect(page.words.map((w) => [w.text, w.bold])).toEqual([['the', false], ['lamp', false]]);
  });

  it('are counted as unknown where no one can tell them, or they run down the page', async () => {
    expect((await read(show(['ab\ue001\ufffd']))).unknown).toBe(0.5);
    expect((await read(show(['ab'], { font: 'down' }))).unknown).toBe(1);
  });
});

describe('a page on its side', () => {
  const sideways: Step[] = [[31, []], [37, ['plain', 10]], [42, [0, 1, -1, 0, 100, 50]], [44, [glyphs('the lamp')]]];

  it('is turned upright, and its boxes go back where they were printed', async () => {
    const page = await read(sideways);
    expect(page.words.map((w) => w.text)).toEqual(['the', 'lamp']);
    expect([page.width, page.height]).toEqual([HEIGHT, WIDTH]);
    const [first] = page.words;
    const printed = asPrinted({ x0: first.x0, x1: first.x1, y0: first.y - 10, y1: first.y }, page);
    expect(printed).toEqual({ x0: 90, x1: 100, y0: 535, y1: 550 });
  });
});

describe('a plot’s points', () => {
  /** Here and there on the page, one after another. */
  const points = (sign: string, count: number) => Array.from({ length: count }, (_, i) => show([sign], { x: 60 + ((i * 137) % 290), y: 150 + ((i * 89) % 401) })).flat();

  it('set as signs, hundreds to a page, aren’t words', async () => {
    expect(await wordsOn([...show(['the lamp']), ...points('+', 500)])).toEqual(['the', 'lamp']);
  });

  it('are left when they’re few, or letters, numbers or dots', async () => {
    expect(await wordsOn(points('+', 100))).toHaveLength(100);
    for (const sign of ['a', '0', '.']) expect(await wordsOn(points(sign, 500))).toHaveLength(500);
  });
});

describe('a page’s pictures and shapes', () => {
  const placed: Step[] = [[10, []], [12, [200, 0, 0, 100, 50, 300]]];

  it('are where they’re drawn', async () => {
    const page = await read([...placed, [85, ['image']], [11, []], box(50, 100, 80, 20)]);
    expect(page.pictures).toEqual([{ x0: 50, y0: 200, x1: 250, y1: 300 }]);
    expect(page.shapes).toEqual([{ x0: 50, y0: 480, x1: 130, y1: 500 }]);
  });

  it('are found though the picture was left out as the file was opened', async () => {
    expect((await read([...placed, [11, []]])).pictures).toHaveLength(1);
    expect((await read([...placed, box(0, 0, 1, 1), [11, []]])).pictures).toHaveLength(0);
  });

  it('are cut to what shows', async () => {
    const page = await read([[10, []], box(50, 300, 100, 50), [29, []], [12, [200, 0, 0, 100, 50, 300]], [85, ['image']], [11, []]]);
    expect(page.pictures).toEqual([{ x0: 50, y0: 250, x1: 150, y1: 300 }]);
  });

  it('take in a curve’s whole reach', async () => {
    const round: Step = [91, [[13, 15], [100, 100, 100, 150, 160, 150, 160, 100]]];
    const [shape] = (await read([round])).shapes;
    expect(shape.x1 - shape.x0).toBeGreaterThan(55);
    expect(shape.y1 - shape.y0).toBeGreaterThan(30);
  });
});
