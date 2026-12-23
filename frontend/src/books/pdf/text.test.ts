import { describe, expect, it } from 'vitest';
import { chunksOf, columnsOf } from './lines';
import type { PageRead } from './page';
import type { Group, Kind } from './paragraphs';
import { blockText, codeText, vocabularyOf } from './text';
import { pageOf, set, type SetLine } from './typeset';

/** A book that says nothing of how words are written. */
const NO_WORDS = { counts: new Map<string, number>(), cutsKorean: false };

/** Every line of some pages as one group. */
function groupOf(pages: PageRead[], kind: Kind = 'text'): Group {
  const lines = pages.flatMap((page, n) => columnsOf(page.words, chunksOf(page)).flatMap((c) => c.lines.map((line) => ({ page: n, line }))));
  return { kind, lines, centred: false, above: null };
}

/** Lines as one text, in a book that says these elsewhere. */
function joined(lines: string[], elsewhere: string[] = [], kind: Kind = 'text', cutsKorean = false) {
  const page = pageOf(set(lines));
  // A line's first and last words aren't counted: they may be halves.
  const book = pageOf(set(elsewhere.map((text) => `so ${text} it`)));
  return blockText(groupOf([page], kind), [page], { counts: vocabularyOf([groupOf([book])], [book]).counts, cutsKorean }).text;
}

describe('a word broken over two lines', () => {
  it('is made whole', () => {
    expect(joined(['she saw the light-', 'house that night'])).toBe('she saw the lighthouse that night');
    expect(joined(['she saw the light\u00ad', 'house that night'])).toBe('she saw the lighthouse that night');
  });

  it('keeps its hyphen when the book writes it so', () => {
    expect(joined(['a well-', 'known lamp'], ['well-known'])).toBe('a well-known lamp');
    expect(joined(['a self-', 'made lamp'], ['self-taught'])).toBe('a self-made lamp');
    expect(joined(['a lamp-', 'lit room'], ['lamp', 'lit'])).toBe('a lamp-lit room');
  });

  it('keeps it before a big letter or after a number', () => {
    expect(joined(['the Anglo-', 'Saxon lamp'])).toBe('the Anglo-Saxon lamp');
    expect(joined(['in the 1920-', 'era lamp'])).toBe('in the 1920-era lamp');
  });

  it('isn’t told by a beginning that goes with or without', () => {
    expect(joined(['a multi-', 'plicative lamp'], ['multi-head'])).toBe('a multiplicative lamp');
  });
});

describe('lines put together', () => {
  it('join a Korean word cut between them, in a book whose lines cut words', () => {
    const cut = ['등대지기는 항구로 내려', '갔다. 어두운 길을', '혼자 걸었다.'];
    expect(joined(cut, ['내려갔다', '길을', '혼자'])).toBe('등대지기는 항구로 내려 갔다. 어두운 길을 혼자 걸었다.');
    expect(joined(cut, ['내려갔다', '길을', '혼자'], 'text', true)).toBe('등대지기는 항구로 내려갔다. 어두운 길을 혼자 걸었다.');
    // Two words the book has are two, though it has them as one as well, but less.
    expect(joined(['길을 오래', '전에 걸었다.'], ['오래', '오래', '전에', '전에', '오래전에'], 'text', true)).toBe('길을 오래 전에 걸었다.');
    // Neither half is a word it has.
    expect(joined(['항구로 돌아', '왔다.'], [], 'text', true)).toBe('항구로 돌아왔다.');
  });

  it('are known to cut Korean words by the lines that plainly do', () => {
    const cuts = (lines: string[]) => {
      const page = pageOf(set(lines));
      return vocabularyOf([groupOf([page])], [page]).cutsKorean;
    };
    expect(cuts(['그는 항구로 내려갔다. 그리고', '다시 항구로 내려', '갔다. 길은 어두웠다.'])).toBe(true);
    expect(cuts(['그는 항구로 내려갔다. 그리고', '다시 항구로', '갔다. 길은 어두웠다.'])).toBe(false);
    expect(cuts(['그는 오래전에 오래 살던 전에 그', '항구에 오래', '전에 살았다.'])).toBe(false);
  });

  it('have a space between them, but not after a long dash or in Japanese', () => {
    expect(joined(['the lamp', 'was lit'])).toBe('the lamp was lit');
    expect(joined(['the lamp—', 'was lit'])).toBe('the lamp—was lit');
    expect(joined(['灯台守は', '毎晩本を'])).toBe('灯台守は毎晩本を');
  });

  it('say where each word is on its page', () => {
    const pages = [pageOf(set(['the light-'])), pageOf(set(['house was lit']))];
    const { text, pieces } = blockText(groupOf(pages), pages, NO_WORDS);
    expect(text).toBe('the lighthouse was lit');
    expect(pieces).toEqual([{ start: 0, page: 0, first: 0, count: 2 }, { start: 9, page: 1, first: 0, count: 3 }]);
  });

  it('leave no space before a stop, though it’s drawn apart', () => {
    expect(joined(['the lamp , and the tide . Then'])).toBe('the lamp, and the tide. Then');
  });

  it('leave out a list’s dot, and the dots across a contents page', () => {
    const page = pageOf(set(['• a lamp']));
    expect(blockText(groupOf([page], 'item'), [page], NO_WORDS, true).text).toBe('a lamp');
    expect(joined(['The Lamp ........ 12'])).toBe('The Lamp 12');
  });
});

describe('small raised numbers', () => {
  const withRaised = (before: string, raised: string, kind: Kind = 'text') => {
    const lines: SetLine[] = [...set([before]), { text: raised, x: 50 + before.replace(/ /g, '').length * 5 + before.split(' ').length * 2.5 - 2, y: 55, size: 6 }];
    const page = pageOf(lines);
    return blockText(groupOf([page], kind), [page], NO_WORDS);
  };

  it('are a note’s mark, never said', () => {
    const { text, marks, styles } = withRaised('the lamp was lit.', '3');
    expect([text, marks, styles]).toEqual(['the lamp was lit.', [{ at: 17, text: '3', page: 0 }], []]);
  });

  it('know the page they’re on, though their paragraph starts on one before', () => {
    const pages = [pageOf(set(['the lamp was'])), pageOf([...set(['lit.']), { text: '3', x: 70, y: 55, size: 6 }])];
    expect(blockText(groupOf(pages), pages, NO_WORDS).marks).toEqual([{ at: 17, text: '3', page: 1 }]);
  });

  it('are a power after a number or a letter, and stay', () => {
    const { text, marks, styles } = withRaised('it was 5 km', '2');
    expect(marks).toEqual([]);
    expect([text, styles.map((s) => s.style)]).toEqual(['it was 5 km 2', ['raised']]);
  });

  it('stay at the start of the note itself', () => {
    const page = pageOf([{ text: '3', x: 50, y: 55, size: 6 }, { text: 'He said so.', x: 56, y: 60, size: 10 }]);
    expect(blockText(groupOf([page], 'note'), [page], NO_WORDS).text).toBe('3 He said so.');
  });
});

describe('styles', () => {
  it('are kept by their letters, and not where the whole line has them', () => {
    const page = pageOf([{ text: 'the', x: 50, y: 60, size: 10 }, { text: 'old lamp', x: 67.5, y: 60, size: 10, italic: true }, { text: 'was', x: 110, y: 60, size: 10 }]);
    expect(blockText(groupOf([page]), [page], NO_WORDS).styles).toEqual([{ start: 4, end: 12, style: 'italic' }]);
    const bold = pageOf(set(['the lamp'], { bold: true }));
    expect(blockText(groupOf([bold], 'heading'), [bold], NO_WORDS).styles).toEqual([]);
  });
});

describe('code', () => {
  it('has its lines and what they’re set in by', () => {
    const page = pageOf([...set(['if lit:'], { mono: true }), ...set(['go()'], { x: 70, y: 72, mono: true })]);
    expect(codeText(groupOf([page], 'code'), [page]).text).toBe('if lit:\n    go()');
  });

  it('may have a word of no width in it, as code copied off the web has', () => {
    const page = pageOf(set(['if lit:', 'go()'], { mono: true }));
    const last = page.words[page.words.length - 1];
    page.words.push({ ...last, text: '\u200b', x0: last.x1 + 6, x1: last.x1 + 6 });
    expect(codeText(groupOf([page], 'code'), [page]).text).toBe('if lit:\ngo() \u200b');
  });
});
