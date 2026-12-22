import { describe, expect, it } from 'vitest';
import { decoded, seriesName } from '@breader/shared';
import { plain } from '../src/manga/plain.ts';

describe('HTML codes as letters', () => {
  it('reads numbers, names and hex, once, and leaves what’s none', () => {
    expect(decoded('Boner&#8217;s &amp; &#x2019;n &hellip; &quot;A&quot;')).toBe('Boner’s & ’n … "A"');
    expect(decoded('&amp;lt;')).toBe('&lt;');
    expect(decoded('Tom &#39;n Ann')).toBe('Tom ’n Ann');
    expect(decoded('R&D; &bogus; &#0; &#55296; &#9999999; A & B')).toBe('R&D; &bogus; &#0; &#55296; &#9999999; A & B');
  });

  it('gives a name kept with its codes the key of one kept without', () => {
    expect(seriesName('Boner&#8217;s Ark').key).toBe(seriesName('Boner’s Ark').key);
    expect(seriesName('Boner&#8217;s Ark (Official Colored)').edition).toBe(seriesName('Boner’s Ark (Official Colored)').edition);
  });
});

describe('a description as plain text', () => {
  it('leaves out lines of facts, of links, and what stands over them', () => {
    const said = '**Year:** 2018 · **Views:** 12,345\n**Status:** Ongoing\nA boy wakes.\n\n**Links:**\n- [Official](https://a.b) | [Raw](https://c.d)\nhttps://e.f/g';
    expect(plain(said)).toBe('A boy wakes.');
  });

  it('keeps a sentence that only looks like one', () => {
    expect(plain('**Drawn by:** Ann · **Told by:** Bo\n## Links\nIt ends.')).toBe('It ends.');
    expect(plain('**Warning:** it gets dark')).toBe('Warning: it gets dark');
    expect(plain('Read [the first](https://a.b) before this')).toBe('Read the first before this');
    expect(plain('It ends.\n[Official site](https://a.b)')).toBe('It ends.\nOfficial site');
    expect(plain('The links between them')).toBe('The links between them');
    expect(plain('1 < 2 and 3 > 2')).toBe('1 < 2 and 3 > 2');
  });

  it('takes HTML’s own marks off, a break as a line', () => {
    expect(plain('<p>One<br/>two <b>three</b></p><p class="x">Four</p>')).toBe('One\ntwo three\nFour');
  });
});
