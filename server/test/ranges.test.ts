import { describe, expect, it } from 'vitest';
import type { MangaChapter } from '@breader/shared';
import { firstMissing, highest } from '../src/manga/readable.ts';
import { unbatched } from '../src/manga/ranges.ts';

/** Each entry's number once those of several chapters are put right, with a * on those. */
function read(...entries: Array<[name: string, number: number]>): string[] {
  const out = unbatched(entries.map(([name, chapterNumber]) => ({ name, chapterNumber })));
  return out.map((e) => `${e.chapterNumber}${e.holds ? '*' : ''}`);
}

describe('entries that hold several chapters', () => {
  it('puts one at its first when its chapters aren’t here by themselves', () => {
    expect(read(['Vol.1 Ch.1-7 : Official Translation (Batch)', 1.7], ['Vol.2 Ch.8', 8])).toEqual(['1*', '8']);
    expect(read(['Chapters 10–12', 10], ['Chapter 13', 13])).toEqual(['10*', '13']);
    expect(read(['Chapter 3 to 5', 3])).toEqual(['3*']);
    expect(read(['Ch. 7-8', 7.8], ['Ch. 9', 9])).toEqual(['7*', '9']);
    expect(read(['Episodes 1 ~ Ep. 4: Start', 1.4])).toEqual(['1*']);
  });

  it('makes one an extra when any of its chapters is here by itself', () => {
    expect(read(['Ch.1-7 (Batch)', 1.7], ['Ch.1', 1], ['Ch.2', 2])).toEqual(['-1*', '1', '2']);
    expect(read(['Ch.1-7 (Batch)', 1.7], ['Ch.7', 7])).toEqual(['-1*', '7']);
    expect(read(['Ch.1-7 (Batch)', 1.7], ['Ch.8', 8], ['Ch.0', 0])).toEqual(['1*', '8', '0']);
    // Another batch of the same chapters is none of them by itself.
    expect(read(['Ch.1-7 (Batch)', 1.7], ['Ch.1-3 (Batch)', 1.3])).toEqual(['1*', '1*']);
  });

  it('leaves a part of a chapter, a title and a date alone', () => {
    expect(read(['Chapter 10.5', 10.5])).toEqual(['10.5']);
    expect(read(['Ch. 7-2', 7.2])).toEqual(['7.2']);
    expect(read(['Chapter 3 - 4 Years Later', 3])).toEqual(['3']);
    expect(read(['Chapter 3 - 4.5 Years Later', 3.4])).toEqual(['3.4']);
    expect(read(['Chapter 3 - 44 Years', 3])).toEqual(['3']);
    // Suwayomi read a 3 and the rest as its title.
    expect(read(['Chapter 3 - 5', 3])).toEqual(['3']);
    expect(read(['Season 2 2024-12-05', 2])).toEqual(['2']);
    // Parts of 1, by the others beside it.
    expect(read(['Ch. 1-2', 1.2], ['Ch. 1-3', 1.3])).toEqual(['1.2', '1.3']);
    expect(read(['Ch. 1', 1], ['Ch. 1-2', 1.2])).toEqual(['1', '1.2']);
  });

  it('counts every chapter one holds as here, an extra’s too', () => {
    const ch = (chapter: string | null, holds?: [number, number]) => ({ chapter, holds }) as MangaChapter;
    expect(firstMissing([ch('1', [1, 7]), ch('8')])).toBe(9);
    expect(firstMissing([ch(null, [1, 7]), ch('1'), ch('8')])).toBe(9);
    expect(firstMissing([ch('1'), ch(null), ch('3')])).toBe(2);
    expect(highest([ch('1', [1, 7])])).toBe(7);
    expect(unbatched([{ name: 'Ch.1-7 (Batch)', chapterNumber: 1.7 }])[0].holds).toEqual([1, 7]);
    expect(read(['Chapters 1-2024', 1])).toEqual(['1']);
  });

  it('knows the same batch from two groups', () => {
    expect(read(['Ch. 5-9', 5.9], ['Ch. 5-9', 5.9])).toEqual(['5*', '5*']);
  });
});
