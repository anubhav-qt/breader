// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readingsAside, readingsIn, readingsWithin, saidAs } from './furigana';
import { sanitize } from './sanitize';

/* A Japanese word's reading: shown over it, out of the book's words, and said in its place. */

/** A paragraph as the reader shows it, once its book is opened. */
function opened(html: string): HTMLElement {
  const page = new DOMParser().parseFromString(`<p>${html}</p>`, 'text/html');
  readingsAside(page);
  const shown = document.createElement('div');
  shown.innerHTML = sanitize(page.body.innerHTML);
  return shown;
}

const said = (block: HTMLElement) => saidAs(block.textContent ?? '', readingsIn(block));

describe('a reading over a word', () => {
  it('is no part of the book’s words, and is still there to show', () => {
    const p = opened('彼は<ruby>弱虫<rp>(</rp><rt>よわむし</rt><rp>)</rp></ruby>だ。');
    expect(p.textContent).toBe('彼は弱虫だ。');
    expect(p.querySelector('rt')?.getAttribute('data-reading')).toBe('よわむし');
  });

  it('is said in the word’s place, once', () => {
    const p = opened('彼は<ruby>弱虫<rt>よわむし</rt></ruby>で、<ruby>袷<rt>あわせ</rt></ruby>を着た。');
    expect(readingsIn(p)).toEqual([{ start: 2, end: 4, say: 'よわむし' }, { start: 6, end: 7, say: 'あわせ' }]);
    expect(said(p)).toBe('彼はよわむしで、あわせを着た。');
  });

  it('may stand over each letter, or after the whole word', () => {
    expect(said(opened('<ruby>東<rt>とう</rt>京<rt>きょう</rt></ruby>へ'))).toBe('とうきょうへ');
    expect(said(opened('<ruby><rb>東</rb><rb>京</rb><rt>とう</rt><rt>きょう</rt></ruby>へ'))).toBe('とうきょうへ');
  });

  it('is kept to its own word, whatever stands before it', () => {
    expect(said(opened('それは<b>とても</b><ruby>静<rt>しず</rt></ruby>かだ'))).toBe('それはとてもしずかだ');
  });

  it('isn’t said when it’s only dots to stress a word, or not kana', () => {
    const dots = opened('<ruby>本<rt>・</rt>当<rt>・</rt></ruby>だ');
    expect(said(dots)).toBe('本当だ');
    expect(dots.querySelector('rt')?.getAttribute('data-reading')).toBe('・');
    expect(said(opened('<ruby>你好<rt>nǐ hǎo</rt></ruby>'))).toBe('你好');
  });

  it('goes with its own sentence, from where that starts, and not with half a word', () => {
    const readings = [{ start: 2, end: 4, say: 'よわむし' }, { start: 10, end: 11, say: 'あわせ' }];
    expect(readingsWithin(readings, 0, 6)).toEqual([{ start: 2, end: 4, say: 'よわむし' }]);
    expect(readingsWithin(readings, 6, 12)).toEqual([{ start: 4, end: 5, say: 'あわせ' }]);
    expect(readingsWithin(readings, 3, 9)).toEqual([]);
  });

  it('leaves a page without any as it was', () => {
    const p = opened('It rained.');
    expect(readingsIn(p)).toEqual([]);
    expect(said(p)).toBe('It rained.');
  });
});
