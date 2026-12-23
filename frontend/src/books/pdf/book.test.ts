import { describe, expect, it } from 'vitest';
import type { Block, Blocks } from './blocks';
import { outlineOf, textFrom } from './book';
import type { OutlineItem } from './chapters';

const base = { centred: false, page: 0, y: 100, scale: 1, bold: false, bullet: false, turn: 0, pieces: [], styles: [], marks: [] };
const block = (kind: Block['kind'], text: string, more: Partial<Block> = {}): Block => ({ ...base, kind, text, ...more });
const picture = (page = 0): Block => block('figure', '', { page, figure: { kind: 'picture', box: { x0: 0, y0: 0, x1: 150, y1: 80 }, photo: true } });
const measures = { size: 10, leading: 1.2, indent: 0, width: 300, margins: [50, 50] as [number, number], bold: false, mono: false };

function read(blocks: Block[], more: Partial<Blocks> = {}, outline: OutlineItem[] = []) {
  const book: Blocks = { blocks, measures, letters: 5000, unknown: 0, worded: 10, scanned: 0, pages: 10, wide: 0, ...more };
  return textFrom(book, outline, 'The Harbour');
}
const html = (blocks: Block[]) => read(blocks).sections.map((s) => s.html).join('');

describe('a PDF’s HTML', () => {
  it('has a tag for each kind of block', () => {
    expect(html([block('text', 'It rained.'), block('quote', 'He said so.'), block('code', 'go()'), block('item', '1. Oars.')])).toBe(
      '<p>It rained.</p><blockquote><p>He said so.</p></blockquote><pre>go()</pre><p data-item>1. Oars.</p>',
    );
    expect(html([block('text', 'for my sister', { centred: true })])).toBe('<p data-mid>for my sister</p>');
  });

  it('puts the dots of a list in one list', () => {
    const dots = ['oars', 'a lamp'].map((text) => block('item', text, { bullet: true }));
    expect(html([...dots, block('text', 'That was all.')])).toBe('<ul><li>oars</li><li>a lamp</li></ul><p>That was all.</p>');
  });

  it('never lets a book’s letters be tags', () => {
    expect(html([block('text', '<img src=x onerror=go()> & "so"')])).toBe('<p>&lt;img src=x onerror=go()&gt; &amp; &quot;so&quot;</p>');
  });

  it('sets styles, one inside another', () => {
    const styles = [{ start: 0, end: 8, style: 'bold' as const }, { start: 4, end: 8, style: 'italic' as const }];
    expect(html([block('text', 'the lamp lit', { styles })])).toBe('<p><b>the </b><b><i>lamp</i></b> lit</p>');
  });

  it('puts notes at the chapter’s end, each gone to from its mark on the same page', () => {
    const lit = block('text', 'It was lit.', { marks: [{ at: 11, text: '1', page: 0 }, { at: 11, text: '9', page: 0 }] });
    const written = html([lit, block('note', '1 In 1911.')]);
    expect(written).toBe('<p>It was lit.<a href="#" data-href="0#s0-n0"><sup data-mark="1"></sup></a><sup data-mark="9"></sup></p><aside data-quiet><p id="s0-n0">1 In 1911.</p></aside>');
  });
});

it('a note’s mark goes to the note on the mark’s own page, not the one its paragraph starts on', () => {
  const over = block('text', 'It was lit.', { marks: [{ at: 11, text: '1', page: 1 }] });
  const written = html([over, block('note', '1 In 1911.'), block('note', '1 In 1920.', { page: 1 })]);
  expect(written).toContain('It was lit.<a href="#" data-href="0#s0-n1">');
});

describe('a PDF’s figures', () => {
  it('are pictures of the page, with the words under them, or over them', () => {
    const under = read([picture(), block('caption', 'Figure 1: The wall')]);
    expect(under.sections[0].html).toBe('<figure><img data-cut="0" data-photo alt="Picture" width="150" height="80" style="width:50%"><figcaption>Figure 1: The wall</figcaption></figure>');
    expect(under.cuts).toEqual([{ page: 0, box: { x0: 0, y0: 0, x1: 150, y1: 80 }, turn: 0, photo: true }]);
    const over = read([block('caption', 'Table 1: The boats'), picture()]);
    expect(over.sections[0].html).toContain('<figcaption>Table 1: The boats</figcaption>');
    expect(over.places[0]).toHaveLength(1);
  });

  it('leave a caption over one alone when it has its own under it', () => {
    const { places, sections } = read([block('caption', 'Figure 1: The wall'), picture(), block('caption', 'Figure 2: The lamp')]);
    expect(places[0]).toHaveLength(2);
    expect(sections[0].html).toContain('<figcaption>Figure 2: The lamp</figcaption>');
  });

  it('never take the words on another page', () => {
    expect(read([picture(0), block('caption', 'Figure 1: The wall', { page: 1 })]).places[0]).toHaveLength(2);
  });
});

describe('a PDF’s chapters', () => {
  const words = (count: number, page: number) => block('text', 'word '.repeat(count).trim(), { page });
  const outline = [{ title: 'The Lamp', page: 1, y: null, level: 0 }, { title: 'The Tide', page: 2, y: null, level: 0 }];

  it('are cut where its outline says, the pages before them by the book’s name', () => {
    const book = read([words(50, 0), block('heading', 'The Lamp', { page: 1, scale: 1.6 }), words(90, 1), block('heading', 'The Tide', { page: 2, scale: 1.6 }), words(90, 2)], {}, outline);
    expect(book.sections.map((s) => [s.title, s.words])).toEqual([['The Harbour', 50], ['The Lamp', 92], ['The Tide', 92]]);
    expect(book.toc.map((t) => [t.title, t.section])).toEqual([['The Lamp', 1], ['The Tide', 2]]);
    expect(book.sections[1].html).toMatch(/^<h1[^>]*>The Lamp<\/h1>/);
  });

  it('have their number and their name both as their heading', () => {
    const chapters = [1, 2, 3].flatMap((page) => [block('heading', `Chapter ${page}`, { page, scale: 1.6 }), block('heading', `The Lamp ${'abc'[page - 1]}`, { page, scale: 1.6 }), words(90, page)]);
    expect(read(chapters).sections[1].html).toMatch(/^<h1[^>]*>Chapter 2<\/h1><h1>The Lamp b<\/h1>/);
  });

  it('are one, with the book’s name, when nothing tells them', () => {
    expect(read([words(50, 0)]).toc).toEqual([{ title: 'The Harbour', section: 0, level: 0 }]);
  });

  it('are cut in two when they’re too long, at a paragraph', () => {
    const book = read(Array.from({ length: 60 }, (_, page) => words(1000, page)));
    expect(book.sections.map((s) => s.words)).toEqual([25_000, 25_000, 10_000]);
    expect(book.places.map((p) => p.length)).toEqual([25, 25, 10]);
  });
});

describe('whether a PDF is read as text', () => {
  const some = [block('text', 'It rained.')];

  it('goes by its letters', () => {
    expect(read(some).readable).toBe(true);
    expect(read(some, { unknown: 0.06 }).readable).toBe(false);
  });

  it('needs words left to read, not signs or pictures alone', () => {
    expect(read([]).readable).toBe(false);
    expect(read([picture()]).readable).toBe(false);
  });

  it('needs words on half its pages, or many on the others', () => {
    expect(read(some, { letters: 300, worded: 5 }).readable).toBe(true);
    expect(read(some, { letters: 1900, worded: 4 }).readable).toBe(false);
    expect(read(some, { letters: 2100, worded: 4 }).readable).toBe(true);
  });

  it('opens as text unless it’s a scan, slides or a picture book', () => {
    expect(read(some).plain).toBe(true);
    expect(read(some, { scanned: 6 }).plain).toBe(false);
    expect(read(some, { wide: 6 }).plain).toBe(false);
    const pictures = [0, 1, 2].map((page) => picture(page));
    expect(read([...some, ...pictures], { pages: 5, letters: 1000 }).plain).toBe(false);
    expect(read([...some, ...pictures], { pages: 5, letters: 1001 }).plain).toBe(true);
    expect(read([...some, ...pictures], { pages: 6, letters: 1000 }).plain).toBe(true);
  });
});

describe('a PDF’s own list of chapters', () => {
  /** A PDF of three pages, 600 high, whose pages are known by the refs 10, 11 and 12. */
  const outlined = (outline: unknown, named: Record<string, unknown[]> = {}) => outlineOf({
    numPages: 3,
    getOutline: async () => outline,
    getDestination: async (name: string) => named[name] ?? null,
    getPageIndex: async ({ num }: { num: number }) => {
      if (num < 10 || num > 12) throw new Error('no such page');
      return num - 10;
    },
    getPage: async () => ({ getViewport: () => ({ convertToViewportPoint: (x: number, y: number) => [x, 600 - y] }) }),
  } as unknown as Parameters<typeof outlineOf>[0]);
  const ref = (num: number) => ({ num, gen: 0 });

  it('knows each one’s page, how far down it is and what it’s under', async () => {
    const items = [{ title: ' The \n Harbour ', dest: [ref(10), { name: 'XYZ' }, 0, 500, 0] }];
    const under = [{ title: 'The Lamp', dest: [ref(11), { name: 'FitH' }, 420] }, { title: 'The Tide', dest: [ref(12), { name: 'Fit' }] }];
    expect(await outlined([{ ...items[0], items: under }])).toEqual([
      { title: 'The Harbour', page: 0, y: 100, level: 0 },
      { title: 'The Lamp', page: 1, y: 180, level: 1 },
      { title: 'The Tide', page: 2, y: null, level: 1 },
    ]);
  });

  it('may name its places, or number their pages', async () => {
    const named = { lamp: [ref(11), { name: 'XYZ' }, 0, null, 0] };
    const items = [{ title: 'The Lamp', dest: 'lamp' }, { title: 'The Tide', dest: [2, { name: 'Fit' }] }];
    expect(await outlined(items, named)).toEqual([
      { title: 'The Lamp', page: 1, y: null, level: 0 },
      { title: 'The Tide', page: 2, y: null, level: 0 },
    ]);
  });

  it('leaves out what points nowhere, and keeps what’s under it', async () => {
    const lost = [null, 'gone', [ref(99), { name: 'Fit' }], [7, { name: 'Fit' }]];
    const items = lost.map((dest) => ({ title: 'Lost', dest, items: [] as unknown[] }));
    items[0].items = [{ title: 'The Lamp', dest: [ref(11), { name: 'Fit' }] }];
    expect(await outlined(items)).toEqual([{ title: 'The Lamp', page: 1, y: null, level: 1 }]);
    expect(await outlined(null)).toEqual([]);
  });
});
