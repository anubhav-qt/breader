import { describe, expect, it } from 'vitest';
import { chunksOf, columnsOf } from './lines';
import { edgesOf, isEnded, measuresOf } from './measure';
import type { PageRead } from './page';
import { LEFT, pageOf, plainPage, RIGHT, set } from './typeset';

const columns = (pages: PageRead[]) => pages.map((page) => columnsOf(page.words, chunksOf(page)));

describe('what’s usual in a book', () => {
  it('is told from its pages', () => {
    const measures = measuresOf(columns([plainPage(true)]));
    expect(measures.leading).toBeCloseTo(1.2);
    expect(measures).toMatchObject({ size: 10, indent: 1.5, width: RIGHT - LEFT, margins: [LEFT, LEFT], bold: false, mono: false });
    expect(measuresOf(columns([plainPage(false)]))).toMatchObject({ indent: 0 });
  });

  it('has a margin for each side of a printed book', () => {
    const texts = Array.from({ length: 8 }, () => 'the harbour was quiet that year and nobody could|');
    const left = pageOf(set(texts));
    const right = pageOf(set(texts, { x: LEFT + 30, right: RIGHT + 30 }));
    expect(measuresOf(columns([left, right, left, right])).margins).toEqual([LEFT, LEFT + 30]);
  });

  it('isn’t told by a page of short speech, whose every line is set in', () => {
    const speech = pageOf(set(Array.from({ length: 30 }, (_, i) => (i % 3 ? '“Gone where?”' : '“Out with the tide, I think.”')), { x: LEFT + 15 }));
    const measures = measuresOf(columns([plainPage(true), speech, plainPage(true)]));
    expect(measures).toMatchObject({ indent: 1.5, width: RIGHT - LEFT, margins: [LEFT, LEFT] });
  });

  it('may be bold, or all in one width', () => {
    const texts = ['the harbour was quiet that year', 'and nobody could say why'];
    expect(measuresOf(columns([pageOf(set(texts, { bold: true }))])).bold).toBe(true);
    expect(measuresOf(columns([pageOf(set(texts, { mono: true }))])).mono).toBe(true);
  });
});

describe('a column’s edges', () => {
  const edges = (texts: string[], margin: number | null) => {
    const page = pageOf(set(texts, { x: LEFT + 60 }));
    return edgesOf(columnsOf(page.words, chunksOf(page))[0], 10, RIGHT - LEFT, margin);
  };

  it('are the book’s own on a page of a few short lines', () => {
    expect(edges(['The Lamp', 'a story'], LEFT)).toEqual({ left: LEFT, right: RIGHT });
    expect(edges(['The Lamp', 'a story'], null)).toEqual({ left: LEFT + 60, right: RIGHT + 60 });
  });

  it('are the book’s own on a page of short speech, each line set in as a first line is', () => {
    const speech = (x: number) => {
      const page = pageOf(set(Array.from({ length: 12 }, () => '“Gone where?” she said.'), { x }));
      return edgesOf(columnsOf(page.words, chunksOf(page))[0], 10, RIGHT - LEFT, LEFT, 1.5);
    };
    expect(speech(LEFT + 15)).toEqual({ left: LEFT, right: RIGHT });
    // Further in than a first line, it's a quote or a poem.
    expect(speech(LEFT + 40).left).toBe(LEFT + 40);
  });

  it('are the lines’ own where they stand further in and go past the book’s right edge', () => {
    const page = pageOf(set(Array.from({ length: 12 }, () => 'the harbour was quiet that year|'), { x: LEFT + 15, right: RIGHT + 15 }));
    expect(edgesOf(columnsOf(page.words, chunksOf(page))[0], 10, RIGHT - LEFT, LEFT, 1.5)).toEqual({ left: LEFT + 15, right: RIGHT + 15 });
  });

  it('are the lines’ own where those are as wide as the book’s', () => {
    const page = pageOf(set(['the harbour was quiet|', 'that year.'], { x: LEFT + 20, right: RIGHT + 20 }));
    expect(edgesOf(columnsOf(page.words, chunksOf(page))[0], 10, RIGHT - LEFT, LEFT)).toEqual({ left: LEFT + 20, right: RIGHT + 20 });
  });
});

describe('a sentence’s end', () => {
  it.each(['It rained.', '“It rained.”', 'It rained.2', 'It rained.*', 'Did it?', '雨が降った。', '「雨？」', '「雨だ」', '（雨だった。）', 'बारिश हुई।', 'هل أمطرت؟'])('is there in %s', (text) => expect(isEnded(text)).toBe(true));
  it.each(['It rained', 'about 3.2', 'the lamp,', '雨が', '雨が、', 'هل أمطرت،'])('isn’t in %s', (text) => expect(isEnded(text)).toBe(false));
});
