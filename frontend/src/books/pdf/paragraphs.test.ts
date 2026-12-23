import { describe, expect, it } from 'vitest';
import { blocksFrom, type Block } from './blocks';
import type { PageRead } from './page';
import { LEFT, pageOf, plainPage, RIGHT, set } from './typeset';

const said = (block: Block) => (block.kind === 'text' ? block.text : `${block.kind}: ${block.text}`);

/** The blocks of some pages, in a book whose other pages are plain. */
function blocksOn(pages: PageRead[], setIn = false): Block[] {
  const { blocks } = blocksFrom([plainPage(setIn), ...pages]);
  return blocks.filter((b) => b.page > 0);
}
const read = (pages: PageRead[], setIn = false) => blocksOn(pages, setIn).map(said);

describe('paragraphs', () => {
  it('start where a first line is set in', () => {
    const page = pageOf(set(['>She counted the oars again and there were|', 'only three.', '>He said nothing at all about the fourth one|', 'until the evening.']));
    expect(read([page], true)).toEqual(['She counted the oars again and there were only three.', 'He said nothing at all about the fourth one until the evening.']);
  });

  it('start after a gap', () => {
    const page = pageOf(set(['She counted the oars again and there were|', 'only three.', '', 'He said nothing at all about the fourth one|', 'until the evening.']));
    expect(read([page])).toEqual(['She counted the oars again and there were only three.', 'He said nothing at all about the fourth one until the evening.']);
  });

  it('go on over a page’s end, and a word broken there is made whole', () => {
    const first = pageOf(set(['She had walked as far as the light-|']));
    const second = pageOf(set(['house before the rain came, and there she waited|', 'for it to stop.']));
    expect(read([first, second])).toEqual(['She had walked as far as the lighthouse before the rain came, and there she waited for it to stop.']);
  });

  it('go on past a picture and the words under it', () => {
    const lines = [
      ...set(['She had walked as far as the old wall and then|']),
      ...set(['Figure 2: The wall in spring.'], { y: 230 }),
      ...set(['turned back before the rain came.'], { y: 260 }),
    ];
    const page = pageOf(lines, { pictures: [{ x0: 100, y0: 80, x1: 300, y1: 210 }] });
    expect(read([page])).toEqual(['She had walked as far as the old wall and then turned back before the rain came.', 'figure: ', 'caption: Figure 2: The wall in spring.']);
  });

  it('never go on from one page’s end into a new one’s heading', () => {
    const first = pageOf(set(['She had walked as far as the old wall and then she|', 'stopped.']));
    const second = pageOf([...set(['The Second Day'], { size: 18 }), ...set(['It rained.'], { y: 100 })]);
    expect(read([first, second])).toEqual(['She had walked as far as the old wall and then she stopped.', 'heading: The Second Day', 'It rained.']);
  });

  it('are one line each in a poem, and not in a quote', () => {
    const poem = set(['The boats are gone, the boats are gone,', 'And nobody will say', 'Where all the oars were left to lie', 'Or who has gone away.'], { x: LEFT });
    expect(read([pageOf(poem)])).toHaveLength(4);
    const quote = set(['We were told that the boats would come back|', 'And that nobody should wait for them on the|', 'Harbour wall after the lamp was lit by the|', 'Keeper.'], { x: 80, right: 320 });
    expect(read([pageOf(quote)])).toEqual(['quote: We were told that the boats would come back And that nobody should wait for them on the Harbour wall after the lamp was lit by the Keeper.']);
  });
});

describe('where a paragraph starts', () => {
  const near = (text: string, width: number) => ({ ...set([text])[0], to: LEFT + width });
  const under = (lines: ReturnType<typeof near>[]) => lines.map((line, i) => ({ ...line, y: 60 + i * 12 }));

  it('is every line of a song whose lines nearly fill the page', () => {
    const song = under([near('Where all the oars were left to lie', 235), near('And nobody will say who has them now', 230), near('Or who has gone away with all the boats', 280)]);
    expect(read([pageOf(song)])).toHaveLength(3);
  });

  it('is never a line that only happens to start big', () => {
    const lines = under([near('Do let the portraits of your uncle and aunt', 235), near('Philips be placed in the gallery beside the lamp', 300)]);
    expect(read([pageOf(lines)])).toHaveLength(1);
  });

  it('is never the margin under a first line that’s set in', () => {
    const page = pageOf([...set(['>He called it The Lamp That', 'Never Went Out.', '>She read it twice.', '>He read it Three', 'Times.', 'And Again', 'And Again'])]);
    expect(read([page], true)[0]).toBe('He called it The Lamp That Never Went Out.');
  });

  it('is never where a name with its first letter comes after a full stop', () => {
    const page = pageOf(set(['It was signed by the keeper and by his sister Mrs.|', 'R. Penhale of the old town.']));
    expect(read([page])).toHaveLength(1);
  });

  it('is each entry of a list, with a stop at its end or not', () => {
    const full = pageOf(set(['1. Count the oars and put them all in the loft.|', '2. Light the lamp.']));
    expect(read([full])).toHaveLength(2);
    const ragged = pageOf(under([near('• three oars and a sail that nobody has mended', 260), near('• the lamp', 45), near('• enough rope', 60)]));
    expect(read([ragged])).toHaveLength(3);
  });

  it('is the margin in a list of books, whose other lines are set in', () => {
    const entry = (n: number) => [`Penhale, R. The Harbour and Its Boats, volume ${n},|`, '>printed in the old town by nobody in particular|', '>and never sold.'];
    expect(read([pageOf(set([1, 2, 3, 4].flatMap(entry)))])).toHaveLength(4);
    const stopped = ['Penhale, R. The Lamp at the End of the Pier, 1911.|', '>Old Town Press, and never sold.'];
    expect(read([pageOf(set([...[1, 2, 3].flatMap(entry), ...stopped]))])).toHaveLength(4);
  });

  it('is a new page’s top after a full stop, but not where books set first lines in', () => {
    const first = pageOf(set(['She had walked as far as the old wall by nightfall.|']));
    const second = pageOf(set(['Then it rained for a week and nobody went out.|', 'It stopped.']));
    expect(read([first, second])).toHaveLength(2);
    expect(read([first, second], true)[0]).toMatch(/nightfall\. Then it rained/);
  });

  it('is a new page’s top after words set to the right by themselves', () => {
    const text = 'Needham, Massachusetts';
    const first = pageOf([...set(['Printed for the author.'], { y: 100 }), { text, x: RIGHT - 107.5, y: 400, size: 10 }]);
    const second = pageOf(set(['Copyright 1915 by nobody.']));
    expect(read([first, second]).slice(-2)).toEqual([text, 'Copyright 1915 by nobody.']);
  });

  it('is never between the halves of a word with a big letter in it', () => {
    const first = pageOf([{ ...set(['It was a lamp of the old Anglo-'])[0], to: LEFT + 200 }]);
    const second = pageOf(set(['Saxon kind.']));
    expect(read([first, second])).toEqual(['It was a lamp of the old Anglo-Saxon kind.']);
  });

  it('is bold words at a new page’s top', () => {
    const first = pageOf(set(['She had walked as far as the old wall by the|']));
    const second = pageOf(set(['What was left of it after the winter and the tide|'], { bold: true }));
    expect(read([first, second])).toHaveLength(2);
  });
});

describe('headings', () => {
  it('are bigger than the text, or bold, or capitals standing alone', () => {
    const page = pageOf([
      ...set(['The Long Winter'], { size: 16 }),
      ...set(['It snowed.'], { y: 90 }),
      ...set(['What was left'], { y: 120, bold: true }),
      ...set(['Very little.'], { y: 140 }),
      ...set(['THE THAW'], { y: 170 }),
      ...set(['It came late.'], { y: 200 }),
    ]);
    expect(read([page])).toEqual(['heading: The Long Winter', 'It snowed.', 'heading: What was left', 'Very little.', 'heading: THE THAW', 'It came late.']);
  });

  it('are never a page of big words', () => {
    const page = pageOf(set(['Who was it that lit the lamp every|', 'night of that long year and who|', 'was it that put it out again at|', 'dawn when no one was there to see|', 'it go?'], { size: 14, leading: 18 }));
    expect(read([page])[0]).not.toMatch(/^heading/);
  });

  it('are never a whole sentence', () => {
    const page = pageOf(set(['It was the end of the long and bitter winter.'], { size: 12 }));
    expect(read([page])).toEqual(['It was the end of the long and bitter winter.']);
  });
});

describe('a big first letter', () => {
  const beside = (letter: string, lines: string[]) => pageOf([
    { text: letter, x: LEFT, y: 80, size: 30 },
    ...set(lines, { x: 70, y: 60 }),
    ...set(['and then it went on along the whole of the wall|', 'to the end.'], { y: 96 }),
  ]);

  it('is put on its word', () => {
    expect(read([beside('T', ['he harbour was quiet that year, and the boats|', 'stayed out for as long as they could manage|'])])[0]).toMatch(/^The harbour was quiet .* manage and then it went on/);
  });

  it('is a word of its own where it can be one', () => {
    expect(read([beside('A', ['boat came in that night with nobody on it, and|', 'the keeper went down with his lamp to see it|'])])[0]).toMatch(/^A boat came in/);
    expect(read([beside('I', ['t was quiet that year, and the boats had stayed|', 'out for as long as they could|'])])[0]).toMatch(/^It was quiet/);
  });
});

describe('lists', () => {
  it('have an item a dot, without the dot', () => {
    const page = pageOf(set(['• three oars and a sail', '• a lamp', '• enough rope']));
    const blocks = blocksOn([page]);
    expect(blocks.map(said)).toEqual(['item: three oars and a sail', 'item: a lamp', 'item: enough rope']);
    expect(blocks.every((b) => b.bullet)).toBe(true);
  });

  it('keep their numbers', () => {
    const page = pageOf(set(['1. Count the oars.', '2. Light the lamp.', '3. Wait.']));
    expect(read([page])).toEqual(['item: 1. Count the oars.', 'item: 2. Light the lamp.', 'item: 3. Wait.']);
  });

  it('aren’t people’s names, or what they say', () => {
    const names = pageOf(set(['R. Penhale', '', 'It was signed.']));
    expect(read([names])).toEqual(['R. Penhale', 'It was signed.']);
    const letters = pageOf(set(['A. Bread', '', 'B. Butter', '', 'C. Cheese']));
    expect(read([letters])).toEqual(['item: A. Bread', 'item: B. Butter', 'item: C. Cheese']);
    const talk = pageOf(set(['>— Where is the fourth oar, the one that I|', 'left here?', '>— There never was a fourth oar, and nobody|', 'left one.']));
    expect(read([talk], true)).toEqual(['— Where is the fourth oar, the one that I left here?', '— There never was a fourth oar, and nobody left one.']);
  });

  it('of chapters have an entry a line', () => {
    const page = pageOf(set(['The Harbour 3', 'The Long Winter 21', 'What was left 40', 'The Thaw 66', 'Afterwards 80']));
    expect(read([page])).toHaveLength(5);
    const after = pageOf(set(['the boats had gone.']));
    expect(read([page, after])[5]).toBe('the boats had gone.');
  });
});

describe('code', () => {
  it('keeps its lines, as far in as they stand', () => {
    const page = pageOf([...set(['for oar in oars:'], { mono: true }), ...set(['count(oar)'], { y: 72, x: LEFT + 20, mono: true })]);
    expect(read([page])).toEqual(['code: for oar in oars:\n    count(oar)']);
  });

  it('may be one line, lines that only stop short, or full ones with some set in', () => {
    const mono = (texts: string[]) => read([pageOf(set(texts, { mono: true }))]);
    expect(mono(['count(oars)'])).toEqual(['code: count(oars)']);
    expect(mono(['count(oars)', 'light(lamp)'])).toEqual(['code: count(oars)\nlight(lamp)']);
    expect(mono(['for oar in every_oar_that_was_left_in_the_loft:|', '>count_it_twice_and_then_put_it_back_where_it_was|'])[0]).toMatch(/^code: .*\n {3}/);
  });

  it('isn’t a letter typed on a machine', () => {
    const page = pageOf(set(['I have taken the small boat and the good oars and|', 'I will not be back for dinner, so do not wait for|', 'me.'], { mono: true }));
    expect(read([page])).toEqual(['I have taken the small boat and the good oars and I will not be back for dinner, so do not wait for me.']);
  });
});

describe('notes', () => {
  const body = ['The keeper had never once lit the lamp himself|', 'in all that time.'];

  it('are small, at the page’s foot, one a number', () => {
    const page = pageOf([...set(body), ...set(['1 He said so in 1911.', '2 His sister said', 'otherwise.'], { y: 500, size: 8, leading: 10 })]);
    expect(read([page])).toEqual(['The keeper had never once lit the lamp himself in all that time.', 'note: 1 He said so in 1911.', 'note: 2 His sister said otherwise.']);
  });

  it('may have a number at the start of a line', () => {
    const page = pageOf([...set(body), ...set(['1 He said that there had been', '40 of them, all told.'], { y: 500, size: 8, leading: 10 })]);
    expect(read([page])[1]).toBe('note: 1 He said that there had been 40 of them, all told.');
  });

  it('are never a whole page of small print, or a contents page', () => {
    const small = pageOf(set(['1 He said so in 1911.', '2 His sister said otherwise.', '3 Nobody asked.', '4 The end.'], { size: 8 }));
    expect(read([small]).some((t) => t.startsWith('note'))).toBe(false);
    const contents = pageOf([...set(['Contents'], { size: 16 }), ...set(['1 The Harbour 3', '2 The Lamp 21', '3 The Tide 40', '4 The Ferry 66'], { y: 100, size: 8 })]);
    expect(read([contents]).some((t) => t.startsWith('note'))).toBe(false);
  });

  it('go on at the next page’s foot when they stop halfway', () => {
    const first = pageOf([...set(body), ...set(['1 He said so in a letter to|'], { y: 500, size: 8 })]);
    const second = pageOf([...set(body), ...set(['his sister, who kept it.'], { y: 500, size: 8 })]);
    expect(read([first, second]).filter((t) => t.startsWith('note'))).toEqual(['note: 1 He said so in a letter to his sister, who kept it.']);
  });

  it('are never small print with no mark', () => {
    const page = pageOf([...set(body), ...set(['Printed in the old town.'], { y: 500, size: 8 })]);
    expect(read([page])[1]).toBe('Printed in the old town.');
  });
});

describe('words set in the middle', () => {
  it('are known to be', () => {
    const text = 'for my sister';
    const wide = text.length * 5;
    const page = pageOf([{ text, x: (LEFT + RIGHT - wide) / 2, y: 200, size: 10 }]);
    expect(blocksOn([page])[0].centred).toBe(true);
    expect(blocksOn([pageOf(set(['It rained.']))])[0].centred).toBe(false);
  });
});

it('a name in the middle of the page stands over what’s said, as in a play', () => {
  const page = pageOf([
    ...set(['MIRA'], { x: 190 }), ...set(['You said the boat would be here by noon, and now|', 'the sun has gone behind the chapel and the soup|', 'is cold.'], { y: 72 }),
    ...set(['JONAS'], { x: 187, y: 108 }), ...set(['I said it would be here by noon if the wind held,|', 'and I never spoke for the wind.'], { y: 120 }),
  ]);
  expect(read([page], true).map((text) => text.replace(/^heading: /, ''))).toEqual([
    'MIRA', 'You said the boat would be here by noon, and now the sun has gone behind the chapel and the soup is cold.',
    'JONAS', 'I said it would be here by noon if the wind held, and I never spoke for the wind.',
  ]);
});

it('two lines in the middle, the second the longer, are one', () => {
  const page = pageOf([...set(['for my sister Ann'], { x: 158 }), ...set(['who kept the lamp for all of us'], { x: 123, y: 72 })]);
  expect(read([page], true)).toHaveLength(1);
});

describe('a quote', () => {
  it('has its one-line parts too', () => {
    const lines = ['We were told that the boats would come back by|', 'nightfall.', '', 'They never did.', '', 'So we went home and nobody spoke of it again in|', 'all that time.'];
    const page = pageOf([...set(['He wrote this from the old town in the spring of|', 'that year.']), ...set(lines, { x: 80, y: 100, right: 320 }), ...set(['Nobody answered him.'], { y: 210 })]);
    expect(read([page])[2]).toBe('quote: They never did.');
  });
});

describe('a scan', () => {
  it('is even, though each word is measured a little differently', () => {
    const sizes = [9, 10, 11.5, 10, 9.2];
    const lines = ['the harbour was quiet that year and nobody could|', 'say why the boats had stopped coming in with the|', 'tide or who had lit the lamp that night when the|', 'keeper was away in the old town with his sister|', 'for the winter.'];
    const page = pageOf(set(lines).map((line, i) => ({ ...line, size: sizes[i] })), { scanned: true });
    expect(blocksFrom([page]).blocks).toHaveLength(1);
  });

  it('has none of the specks read as letters', () => {
    const page = pageOf([...set(['the harbour was quiet that year and nobody could|', 'say why.']), ...set(['(J^r 3TJ'], { y: 300 })], { scanned: true });
    expect(blocksFrom([page]).blocks.map((b) => b.text)).toEqual(['the harbour was quiet that year and nobody could say why.']);
  });
});
