// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { BookRecord } from '../../books/types';

/* What an audiobook reads, and how long it comes to, in each language. */

let html = '';
vi.mock('../../books/load', () => ({ loadRecord: async () => ({ kind: 'flow', sections: [{ title: '', html }] }) }));
vi.mock('../../lib/api', () => ({ api: { onVia: () => {} }, ApiError: class ApiError extends Error {}, OfflineError: class OfflineError extends Error {} }));

const { planOf } = await import('./plan');
const { langIn, lengthOf, sizeOf } = await import('./audiobooks');
const rec = {} as BookRecord;

describe('planOf', () => {
  it('cuts sentences as the book’s language ends them', async () => {
    html = '<p>Den 3. mai regnet det. Hun ventet.</p>';
    expect((await planOf(rec, 'no')).parts).toEqual([['Den 3. mai regnet det.', 'Hun ventet.']]);
    html = '<p>「行くの？」と彼は言った。雨だった。</p>';
    expect((await planOf(rec, 'ja')).parts).toEqual([['「行くの？」と彼は言った。', '雨だった。']]);
  });

  it('says a word’s reading in its place', async () => {
    html = '<p>彼は<ruby>弱虫<rt data-reading="よわむし"></rt></ruby>だ。</p>';
    expect((await planOf(rec, 'ja')).parts).toEqual([['彼はよわむしだ。']]);
  });

  it('counts Japanese by its letters', async () => {
    html = '<p>雨が窓を流れていた。</p>';
    expect((await planOf(rec, 'ja')).words).toBe(5);
  });
});

describe('an audiobook’s length', () => {
  it('goes by how fast its language’s voices speak', () => {
    expect(lengthOf(1700, 'en')).toBe(10);
    expect(lengthOf(1700, 'fi')).toBeGreaterThan(lengthOf(1700, 'en'));
    expect(sizeOf(1700, 'fi')).toBeGreaterThan(sizeOf(1700, 'en'));
  });

  it('takes the language from the voice, and English for one of the old ones', () => {
    expect(langIn('phonon:yui')).toBe('ja');
    expect(langIn('kokoro:af_heart')).toBe('en');
    expect(langIn(undefined)).toBe('en');
  });
});
