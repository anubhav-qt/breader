import { describe, expect, it } from 'vitest';
import { isLater, placeInSeries, type MarkLike } from '@breader/shared';
import { book, primary, push, registered } from './helpers.ts';

/*
 * How far a reader has really read (reading_states.mark), as the server keeps it. A book's mark goes
 * by how far through it is; a manga series' by its chapter, since a chapter that comes out, or a copy
 * with more of them, makes the same place a smaller share of the series. The rule is written twice,
 * shared/src/marks.ts and mark_later in SQL, and used by both ways a push is applied.
 */

/** A place on page `page` of chapter `chapter`, `progress` into the series. */
const inChapter = (chapter: number, progress: number, over: MarkLike = {}, page = 0) => ({
  pos: { section: 0, block: (Math.round(chapter * 100) + 1) * 1000 + page, offset: 0 },
  progress,
  line: `Chapter ${chapter}`,
  ...over,
});

/** A place in a chapter with no number, the numbered ones before it read or not said. */
const inExtra = (progress: number, chapters?: number) => {
  const mark: MarkLike & { line: string } = { pos: { block: 0 }, progress, line: 'Extra' };
  if (chapters !== undefined) mark.chapters = chapters;
  return { ...mark, pos: { section: 0, block: 0, offset: 0 } };
};

describe('which mark is later, in SQL as in the app', () => {
  const marks: MarkLike[] = [
    {},
    { progress: 0.4 },
    { progress: 0.4, n: 1 },
    { pos: null, progress: 0.4 },
    { pos: {}, progress: 0.2 },
    { chapters: 12 },
    { chapters: 12.7, progress: 0.3 },
    { chapters: -3, progress: 0.3 },
    inExtra(0.2),
    inExtra(0.99, 0),
    inExtra(0.5, 49),
    inExtra(1, 49),
  ];
  for (const chapter of [0, 1, 10, 10.5, 49, 50, 1234.56]) {
    marks.push(inChapter(chapter, 0.2), inChapter(chapter, 0.98, {}, 17), inChapter(chapter, 1, {}, 3), inChapter(chapter, 0.1, { n: 1 }));
  }

  it('agrees on every pair, for a series and for a book', async () => {
    const pairs: Array<{ a: MarkLike; b: MarkLike }> = [];
    for (const a of marks) {
      for (const b of marks) pairs.push({ a, b });
    }
    const { rows } = await primary.pool.query<{ series: boolean; book: boolean }>(
      `SELECT mark_later(p.value -> 'a', p.value -> 'b', true) AS series, mark_later(p.value -> 'a', p.value -> 'b', false) AS book
         FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS p(value, i) ORDER BY p.i`,
      [JSON.stringify(pairs)],
    );
    expect(rows).toHaveLength(pairs.length);
    pairs.forEach(({ a, b }, i) => {
      const pair = JSON.stringify({ a, b });
      expect(rows[i].series, `series ${pair}`).toBe(isLater(a, b, true));
      expect(rows[i].book, `book ${pair}`).toBe(isLater(a, b, false));
    });
  });

  it('puts each mark at the same place in its series', async () => {
    const { rows } = await primary.pool.query<{ place: number | null }>(
      'SELECT mark_place(m.value) AS place FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS m(value, i) ORDER BY m.i',
      [JSON.stringify(marks)],
    );
    expect(rows.map((r) => r.place)).toEqual(marks.map((m) => placeInSeries(m)));
  });

  it('takes any mark over none, and none over nothing', async () => {
    const { rows } = await primary.pool.query(
      `SELECT mark_later('{"progress":0}', NULL, true) AS first, mark_later(NULL, '{"progress":0}', true) AS lost, mark_later(NULL, NULL, true) AS neither`,
    );
    expect(rows[0]).toEqual({ first: true, lost: false, neither: false });
  });
});

/** The two ways a push is applied: all in one Postgres call, or change by change once it holds any other kind. */
const ways = [
  { way: 'in one Postgres call', beside: [] },
  { way: 'change by change', beside: [{ type: 'settings.put', prefs: { theme: 'night' } }] },
];

describe.each(ways)('a mark pushed $way', ({ beside }) => {
  /** A reader with one book, and what they read of it: `read` pushes a mark, `kept` is the one the server has. */
  async function reading(over: Parameters<typeof book>[0]) {
    const { b, libraryId } = await registered();
    const a = book(over);
    await b.post('/v1/sync/push', push(`${libraryId}-seed`, { type: 'book.put', book: a }));
    const read = async (mark: MarkLike) => {
      const state = { progress: mark.progress, line: '', lastOpened: Date.now(), mark };
      const r = await b.post('/v1/sync/push', push(libraryId, { type: 'read.put', bookId: a.id, read: state }, ...beside));
      expect(r.body.rejected).toEqual([]);
    };
    const kept = async () => (await b.get('/v1/sync/pull?since=0')).body.reads[0].read.mark;
    return { read, kept };
  }
  const series = () => reading({ source: 'remote', format: 'CBZ', url: 'mangadex:4f0a7b1e-6f0a-4b7e-9d3b-0d6a4b7e9d3b:en' });

  it('moves on with the chapter, though more came out since and it’s a smaller share', async () => {
    const { read, kept } = await series();
    await read(inChapter(49, 48.5 / 50));
    await read(inChapter(55, 54.5 / 60));
    expect(await kept()).toEqual(inChapter(55, 54.5 / 60));
  });

  it('moves on from the end of a finished series into its new chapter', async () => {
    const { read, kept } = await series();
    await read(inChapter(10, 1, {}, 19));
    await read(inChapter(11, 10.1 / 11));
    expect(await kept()).toEqual(inChapter(11, 10.1 / 11));
  });

  it('stays where it was for an earlier chapter, however big a share of a shorter copy', async () => {
    const { read, kept } = await series();
    await read(inChapter(55, 54.5 / 60));
    await read(inChapter(49, 48.5 / 50));
    expect(await kept()).toEqual(inChapter(55, 54.5 / 60));
    // The same chapter, an earlier page.
    await read(inChapter(55, 0.99));
    await read(inChapter(55, 0.95, {}, 4));
    await read(inChapter(55, 0.96, {}, 2));
    expect(await kept()).toEqual(inChapter(55, 0.95, {}, 4));
  });

  it('goes back only for a new reading', async () => {
    const { read, kept } = await series();
    await read(inChapter(55, 54.5 / 60));
    await read(inChapter(1, 0.01, { n: 1 }));
    expect(await kept()).toEqual(inChapter(1, 0.01, { n: 1 }));
  });

  it('puts an extra after the numbered chapters read before it, and the next chapter after the extra', async () => {
    const { read, kept } = await series();
    await read(inChapter(12, 0.8));
    await read(inExtra(0.99, 12));
    expect(await kept()).toEqual(inExtra(0.99, 12));
    await read(inChapter(13, 0.85));
    expect(await kept()).toEqual(inChapter(13, 0.85));
    await read(inExtra(0.99, 12));
    expect(await kept()).toEqual(inChapter(13, 0.85));
  });

  it('goes by how far through it is for a book, whatever its paragraph', async () => {
    const { read, kept } = await reading({});
    const at = (section: number, block: number, progress: number) => ({ pos: { section, block, offset: 0 }, progress, line: '' });
    await read(at(3, 2400, 0.3));
    await read(at(4, 1000, 0.35));
    expect(await kept()).toEqual(at(4, 1000, 0.35));
    await read(at(4, 9000, 0.34));
    expect(await kept()).toEqual(at(4, 1000, 0.35));
  });
});
