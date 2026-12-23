import { describe, expect, it } from 'vitest';
import { AiFile, aiProblems, printOf } from '@breader/shared';
import { castFor, cutAt, revisitFor, seriesId, voicesFor } from '../src/lib/ai.ts';
import { aiFile } from './ai-fixture.ts';

const f = aiFile();
const at = (s: number, b: number) => revisitFor(f, [s, b]);
const people = (s: number, b: number) => at(s, b).people.map((p) => p.name);

describe('the spoiler line', () => {
  it('starts from a sound file', () => {
    expect(AiFile.parse(f)).toEqual(f);
    expect(aiProblems(f)).toEqual([]);
  });

  it('stops at the read mark, or goes to the end once the book is read', () => {
    expect(cutAt(null)).toEqual([0, 0]);
    expect(cutAt({ pos: { section: 1, block: 4 }, progress: 0.4 })).toEqual([1, 4]);
    expect(cutAt({ pos: { section: 0, block: 2 }, progress: 0.1, n: 1 })).toBeNull();
    expect(cutAt({ pos: { section: 2, block: 9 }, progress: 1 })).toBeNull();
  });

  it('shows no one before they come in', () => {
    expect(people(0, 0)).toEqual([]);
    expect(at(0, 0).places.map((p) => p.name)).toEqual(['The station']);
    expect(people(0, 5)).toEqual(['the girl']);
    expect(people(0, 6)).toEqual(['the girl', 'the stranger']);
  });

  it('goes by the name, the facts and the events so far', () => {
    const [anna] = at(1, 2).people;
    expect(anna).toMatchObject({ name: 'Anna', also: ['the girl'], about: 'A girl at the station.', events: [[0, 4, 'Misses her train.']], first: [0, 1], seen: [0, 1] });
    expect(at(1, 3).people[0].about).toBe('Anna, a painter.');
    expect(at(2, 5).people[0].events.map((e) => e[2])).toEqual(['Misses her train.', 'Leaves the city.']);
  });

  it('keeps a secret until the book tells it', () => {
    expect(people(1, 7)).toEqual(['Anna', 'the stranger', 'Tomas']);
    const later = at(1, 8).people;
    expect(later.map((p) => p.name)).toEqual(['Anna', 'Tomas']);
    expect(later[1]).toMatchObject({
      also: ['the stranger'],
      about: 'Anna’s brother, back from the sea.',
      events: [[1, 1, 'Follows Anna home.'], [1, 6, 'Writes to Anna.']],
      first: [0, 6],
    });
  });

  it('never lets a word from further on through', () => {
    const early = JSON.stringify(at(1, 2));
    for (const later of ['painter', 'Leaves the city', 'Tomas', 'tomas', 'brother', 'Mara', 'mara', 'landlady']) expect(early).not.toContain(later);
    expect(early).not.toContain('"id"');
    // Tomas is in by 1:7, but that he's the stranger isn't.
    const stranger = at(1, 7).people.find((p) => p.name === 'the stranger');
    expect(JSON.stringify(stranger)).not.toContain('Tomas');
  });

  it('gives it all once the book is read', () => {
    const all = revisitFor(f, null);
    expect(all.upTo).toBeNull();
    expect(all.people.map((p) => p.name)).toEqual(['Anna', 'Tomas', 'Mara']);
  });
});

/*
 * A PDF's mark is a page and which of the paragraphs on it. Three chapters of ten paragraphs, five
 * pages: the second page starts in the first chapter and the fourth in the second.
 */
describe('the spoiler line in a PDF', () => {
  const paged = { pages: [[0, 0], [0, 4], [0, 9], [1, 5], [2, 7]] as Array<[number, number]>, sections: f.sections };
  const cut = (page: number, block: number, p = paged) => cutAt({ pos: { section: page, block }, progress: 0.5 }, p);

  it('counts on from the page’s first paragraph', () => {
    expect(cut(0, 0)).toEqual([0, 0]);
    expect(cut(1, 0)).toEqual([0, 4]);
    expect(cut(1, 2)).toEqual([0, 6]);
    expect(cut(3, 1)).toEqual([1, 6]);
  });

  it('carries on into the next chapter, and past one with no paragraphs', () => {
    expect(cut(2, 0)).toEqual([0, 9]);
    expect(cut(2, 1)).toEqual([1, 0]);
    expect(cut(2, 3)).toEqual([1, 2]);
    const gap = { pages: [[0, 9], [2, 4]] as Array<[number, number]>, sections: ['10:0000000a', '0:811c9dc5', '10:0000000c'] };
    expect(cut(0, 1, gap)).toEqual([2, 0]);
  });

  it('never goes past where the next page starts', () => {
    expect(cut(1, 5)).toEqual([0, 9]);
    expect(cut(1, 6)).toEqual([0, 9]);
    expect(cut(1, 500)).toEqual([0, 9]);
    // Carried over a chapter’s end and still held.
    expect(cut(2, 30)).toEqual([1, 5]);
  });

  it('runs to the book’s last paragraph on the last page, and never past it', () => {
    expect(cut(4, 0)).toEqual([2, 7]);
    expect(cut(4, 2)).toEqual([2, 9]);
    expect(cut(4, 3)).toEqual([2, 9]);
    expect(cut(4, 40)).toEqual([2, 9]);
  });

  it('takes a page the file doesn’t know as the end', () => {
    expect(cut(5, 0)).toEqual([2, 9]);
    expect(cut(99, 3)).toEqual([2, 9]);
  });

  it('goes by the plain place in a book whose file has no pages', () => {
    for (const pages of [null, undefined]) {
      expect(cutAt({ pos: { section: 1, block: 4 }, progress: 0.4 }, { pages: pages as null, sections: f.sections })).toEqual([1, 4]);
    }
    expect(cutAt({ pos: { section: 1, block: 4 }, progress: 0.4 }, null)).toEqual([1, 4]);
  });

  it('has nothing read with no mark, and all of it once finished', () => {
    expect(cutAt(null, paged)).toEqual([0, 0]);
    expect(cutAt({ progress: 0.4 }, paged)).toEqual([0, 0]);
    expect(cutAt({ pos: { section: 1, block: 0 }, progress: 1 }, paged)).toBeNull();
    expect(cutAt({ pos: { section: 1, block: 0 }, progress: 0.1, n: 1 }, paged)).toBeNull();
  });

  it('takes a file with its pages, or without', () => {
    const pdf = { reading: 1, pages: paged.pages };
    expect(AiFile.parse({ ...f, format: 'PDF', pdf }).pdf).toEqual(pdf);
    expect(AiFile.parse(f).pdf).toBeUndefined();
    expect(aiProblems({ ...f, pdf })).toEqual([]);
    expect(AiFile.safeParse({ ...f, pdf: { pages: paged.pages } }).success).toBe(false);
    expect(AiFile.safeParse({ ...f, pdf: { reading: 1, pages: [[0, -1]] } }).success).toBe(false);
    expect(AiFile.safeParse({ ...f, pdf: { ...pdf, more: 1 } }).success).toBe(false);
  });

  it('says so when a page starts at no paragraph', () => {
    const pages: Array<[number, number]> = [[0, 0], [0, 10], [3, 0], [2, 9]];
    expect(aiProblems({ ...f, pdf: { reading: 1, pages } })).toEqual([
      'a page starts at 0:10, which isn’t a paragraph',
      'a page starts at 3:0, which isn’t a paragraph',
    ]);
  });
});

describe('voice marks', () => {
  const v = voicesFor(f);

  it('says whose voice the narration takes, and only when it changes', () => {
    expect(v.narration).toEqual([
      [0, 0, 'F'],
      [1, 0, null],
      [1, 8, 'M'],
      [2, 0, null],
      [2, 5, 'M'],
    ]);
  });

  it('keeps the lines by a woman or a man, and nothing that names anyone', () => {
    expect(v.spans).toEqual([[0, 2, 0, 10, 'F'], [1, 9, 0, 4, 'M']]);
    expect(v.sections).toEqual(f.sections);
    const sent = JSON.stringify(v);
    for (const name of ['Anna', 'Tomas', 'stranger', 'anna']) expect(sent).not.toContain(name);
  });

  it('says everyone’s id across the series, by key, the generic speakers left out', () => {
    const crowd = aiFile();
    crowd.voices.cast[1] = { id: 'crowd', name: 'Several people at once', g: 'N' };
    expect(voicesFor(crowd).ids).toEqual([[0, seriesId('anna')], [2, seriesId('tomas')]]);
  });
});

describe('the cast', () => {
  const castAt = (p: [number, number] | null, file = f) => castFor({ made: file.made, voices: file.voices, people: file.revisit.people }, p);
  const cast = (s: number, b: number) => castAt([s, b]).people.map((c) => [c.name, c.g, c.lines]);

  it('has only who the reader has heard from, by the names they know them by', () => {
    // Through her eyes from the first paragraph, before the book names her.
    expect(castAt([0, 0]).people).toEqual([{ key: 0, id: seriesId('anna'), name: 'the girl', g: 'F', lines: 0, voice: { phonon: 'everly' } }]);
    expect(cast(0, 3)).toEqual([['the girl', 'F', 1], ['the stranger', 'N', 1]]);
    expect(cast(1, 7)).toEqual([['Anna', 'F', 1], ['the stranger', 'N', 1]]);
  });

  it('counts lines so far, the most first, and sounds as the reader believes', () => {
    expect(cast(1, 9)).toEqual([['the stranger', 'M', 2], ['Anna', 'F', 1]]);
    expect(castAt(null).people.map((c) => c.name)).toEqual(['the stranger', 'Anna', 'Tomas']);
    expect(castAt(null).upTo).toBeNull();
  });

  it('never lets a name, a line or a voice from further on through', () => {
    const early = JSON.stringify(castAt([0, 3]));
    for (const later of ['Anna', 'Tomas', 'alan', 'bm_george']) expect(early).not.toContain(later);
  });

  it('leaves out the generic speakers', () => {
    const crowd = aiFile();
    crowd.voices.cast[1] = { id: 'crowd', name: 'Several people at once', g: 'N' };
    expect(castAt([1, 9], crowd).people.map((c) => c.name)).toEqual(['Anna']);
  });

  it('has everyone in a book marked before voices were picked, without voices', () => {
    const old = aiFile();
    for (const c of old.voices.cast) delete c.voice;
    expect(castAt([1, 9], old).people).toEqual([
      { key: 1, id: seriesId('stranger'), name: 'the stranger', g: 'M', lines: 2, voice: null },
      { key: 0, id: seriesId('anna'), name: 'Anna', g: 'F', lines: 1, voice: null },
    ]);
  });

  it('has everyone cast before Phonon without voices, and picks only Phonon’s', () => {
    const old = aiFile();
    old.voices.cast[0].voice = { piper: 'kristin', kokoro: 'af_heart' };
    expect(castAt([1, 9], old).people.find((c) => c.key === 0)?.voice).toBeNull();
    expect(castAt([1, 9], old).people.find((c) => c.key === 1)?.voice).toEqual({ phonon: 'miles' });
    expect(voicesFor(old).picks).toEqual([[1, 'miles'], [2, 'hugh']]);
  });

  it('goes by the marker’s name for someone with no Revisit entry', () => {
    const bare = aiFile();
    bare.revisit.people = [];
    expect(castAt([0, 3], bare).people.map((c) => c.name)).toEqual(['Anna', 'the stranger']);
  });

  it('gives everyone the same id in every book of a series, and never their cast id', () => {
    // The next volume, with someone new ahead of her in its cast.
    const next = aiFile();
    next.voices.cast.unshift({ id: 'mara', name: 'Mara', g: 'F' });
    for (const sp of next.voices.spans) sp[5] += 1;
    for (const n of next.voices.narration) {
      if (n[2] >= 0) n[2] += 1;
      if (n[3] >= 0) n[3] += 1;
    }
    const anna = castAt([0, 3]).people.find((c) => c.key === 0)!;
    const again = castAt([0, 3], next).people.find((c) => c.key === 1)!;
    expect(again.id).toBe(anna.id);
    expect(anna.id).not.toContain('anna');
    expect(voicesFor(next).ids).toEqual([[0, seriesId('mara')], [1, anna.id], [2, seriesId('stranger')], [3, seriesId('tomas')]]);
  });
});

describe('a section’s fingerprint', () => {
  it('is the one the AI tools write, so the app knows the text is the same', () => {
    // Values from ai/tools/lib.ts fingerprint.
    expect(printOf([])).toBe('0:811c9dc5');
    expect(printOf(['One.'])).toBe('1:ccbaa073');
    expect(printOf(['“Hello,” she said.', 'Chapter 2', 'Ünïcödé \u2014 and more…'])).toBe('3:db98d78f');
  });
});
