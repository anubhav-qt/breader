// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

/* A chapter's sentences, in the order they're read, as the voice is given them. */

vi.mock('../../lib/api', () => ({ api: { onVia: () => {} }, ApiError: class ApiError extends Error {}, OfflineError: class OfflineError extends Error {} }));

const { inOrder, paragraphsIn, sentenceOf } = await import('./sections');
const { saidFor } = await import('./narration');

function blocksOf(html: string): HTMLElement[] {
  document.body.innerHTML = html;
  return Array.from(document.body.querySelectorAll('p'));
}

describe('a chapter’s sentences', () => {
  it('are cut as their language ends them', () => {
    const blocks = blocksOf('<p>Den 3. mai regnet det. Hun ventet.</p>');
    expect(inOrder(0, blocks, [], { lang: 'no' }).map((s) => s.text)).toEqual(['Den 3. mai regnet det. ', 'Hun ventet.']);
    expect(inOrder(0, blocks, [], { lang: 'en' }).map((s) => s.text)).toEqual(['Den 3. ', 'mai regnet det. ', 'Hun ventet.']);
  });

  it('are cut the same for a paragraph’s number and a tap on it', () => {
    const blocks = blocksOf('<p>Den 3. mai regnet det. Hun ventet.</p>');
    expect(paragraphsIn(0, blocks, 'no')[0].s.text).toBe('Den 3. mai regnet det. ');
    expect(sentenceOf(0, 0, blocks[0], 8, 'no')?.text).toBe('Den 3. mai regnet det. ');
  });

  it('are said with their book’s readings, and shown as they’re written', () => {
    const word = (kanji: string, kana: string) => `<ruby>${kanji}<rt data-reading="${kana}"></rt></ruby>`;
    const blocks = blocksOf(`<p>雨だ。${word('弱虫', 'よわむし')}だ。</p><p>${word('清', 'きよ')}が来た。</p>`);
    const list = inOrder(0, blocks, [], { lang: 'ja' });
    expect(list.map((s) => s.text)).toEqual(['雨だ。', '弱虫だ。', '清が来た。']);
    expect(list.map((s) => saidFor(s, 'ja'))).toEqual(['雨だ。', 'よわむしだ。', 'きよが来た。']);
  });
});
