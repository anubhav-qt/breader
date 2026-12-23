import { describe, expect, it } from 'vitest';
import type { Block } from './blocks';
import { chaptersIn, type OutlineItem } from './chapters';

const base = { centred: false, y: 100, scale: 1, bold: false, bullet: false, turn: 0, pieces: [], styles: [], marks: [] };
const heading = (text: string, page: number, scale = 1.6): Block => ({ ...base, kind: 'heading', text, page, scale });
const words = (count: number, page: number): Block => ({ ...base, kind: 'text', text: 'word '.repeat(count).trim(), page });

function told(blocks: Block[], outline: OutlineItem[] = []) {
  const wordsTo = [0];
  for (const { text } of blocks) wordsTo.push(wordsTo[wordsTo.length - 1] + text.split(' ').length);
  const { starts, toc } = chaptersIn(blocks, outline, wordsTo);
  return { starts: starts.map((s) => `${s.block} ${s.title}`), toc: toc.map((t) => `${'  '.repeat(t.level)}${t.title}`) };
}

describe('a PDF’s chapters', () => {
  it('start where its outline says, at the heading of that name', () => {
    const blocks = [words(50, 0), heading('2. The River', 1), words(90, 1), heading('3. The Town', 1), words(90, 2)];
    const outline = [{ title: 'The River', page: 1, y: null, level: 0 }, { title: 'The Town', page: 1, y: null, level: 0 }];
    expect(told(blocks, outline).starts).toEqual(['1 The River', '3 The Town']);
  });

  it('leave out an outline’s one title over all the chapters', () => {
    const blocks = [heading('One', 0), words(90, 0), heading('Two', 1), words(90, 1)];
    const outline = [{ title: 'My Book', page: 0, y: null, level: 0 }, { title: 'One', page: 0, y: null, level: 1 }, { title: 'Two', page: 1, y: null, level: 1 }];
    expect(told(blocks, outline).starts).toEqual(['0 One', '2 Two']);
  });

  it('are told by their names when there’s no outline, a number and its name as one', () => {
    const blocks = [1, 2, 3].flatMap((n) => [heading(`Chapter ${n}`, n), heading(`The ${n}th Night`, n), words(90, n)]);
    expect(told(blocks).starts).toEqual(['0 Chapter 1: The 1th Night', '3 Chapter 2: The 2th Night', '6 Chapter 3: The 3th Night']);
  });

  it('never take a first line set big and broken for the chapter’s name', () => {
    const blocks = [1, 2, 3].flatMap((n) => [heading(`Chapter ${n}`, n), heading('OLONEL FITZWILLIAM’S man-', n), words(90, n)]);
    expect(told(blocks).starts[0]).toBe('0 Chapter 1');
  });

  it('list the headings inside them, but nothing someone shouts', () => {
    const shouted = ['“REPORT TO SHELTERS IMMEDIATELY.”', 'BITE BITE BITE!'];
    const blocks = [1, 2, 3].flatMap((n) => [heading(`Chapter ${n}`, n), words(90, n), ...[...shouted, 'A Letter'].map((t) => heading(t, n, 1.2)), words(50, n)]);
    expect(told(blocks).toc.slice(0, 3)).toEqual(['Chapter 1', '  A Letter', 'Chapter 2']);
  });

  it('aren’t a contents page’s names, which have no words between them', () => {
    const names = [1, 2, 3].map((n) => heading(`Chapter ${n}`, 0));
    const blocks = [...names, ...[1, 2, 3].flatMap((n) => [heading(`Chapter ${n}`, n), words(90, n)])];
    expect(told(blocks).starts).toEqual(['3 Chapter 1', '5 Chapter 2', '7 Chapter 3']);
  });

  it('are none for a book with no headings', () => {
    expect(told([words(500, 0), words(500, 1)])).toEqual({ starts: [], toc: [] });
  });
});
