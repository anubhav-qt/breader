import { describe, expect, it } from 'vitest';
import { plainNumbers } from './bigLetter';
import type { FlowBook } from './types';

const after = (html: string) => {
  const book = { kind: 'flow', sections: [{ html }] } as unknown as FlowBook;
  plainNumbers(book);
  return book.sections[0].html;
};

describe('a chapter’s big first letter', () => {
  it('is not given to a number', () => {
    expect(after('<h2>One</h2><p>1. It rained.</p>')).toBe('<h2>One</h2><p data-plain="">1. It rained.</p>');
    expect(after('<h1>One</h1>\n<p id="a"><b>“1984</b> was cold.</p>')).toBe('<h1>One</h1>\n<p id="a" data-plain=""><b>“1984</b> was cold.</p>');
  });
  it('is not given to a letter under its reading', () => {
    expect(after('<h2>一</h2><p><ruby>弱虫<rt data-reading="よわむし"></rt></ruby>だ。</p>')).toBe('<h2>一</h2><p data-plain=""><ruby>弱虫<rt data-reading="よわむし"></rt></ruby>だ。</p>');
    expect(after('<h2>一</h2><p>彼は<ruby>弱虫</ruby>だ。</p>')).toBe('<h2>一</h2><p>彼は<ruby>弱虫</ruby>だ。</p>');
  });
  it('stays on words, and no other paragraph is touched', () => {
    for (const html of ['<h2>1</h2><p>It rained 3 days.</p>', '<h2>One</h2><p>It rained.</p><p>1. Then it stopped.</p>', '<h2>One</h2><pre>1</pre>', '<h2>One</h2><p></p><p>1</p>']) {
      expect(after(html)).toBe(html);
    }
  });
});
