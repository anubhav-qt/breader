import { describe, expect, it } from 'vitest';
import type { ListEntry, TrackerList } from '@breader/shared/manga';
import { listInPages } from './pages';

const entry = (id: number): ListEntry => ({ id, title: `Listed ${id}`, status: 'reading', chapters: 0, of: null, at: null, card: null });

/** A server's list in pages, and the pages asked for. */
function server(pages: TrackerList[]) {
  const asked: number[] = [];
  const read = async (page: number) => {
    asked.push(page);
    const got = pages[page - 1];
    if (!got) throw new Error(`no page ${page}`);
    return got;
  };
  return { read, asked };
}

async function all(lots: AsyncIterable<ListEntry[]>): Promise<number[][]> {
  const out: number[][] = [];
  for await (const lot of lots) out.push(lot.map((e) => e.id));
  return out;
}

describe('a list read a page at a time', () => {
  it('reads the first page now and each later one only as it’s asked for', async () => {
    const s = server([
      { entries: [entry(1), entry(2)], next: 2 },
      { entries: [entry(3)], next: 3 },
      { entries: [entry(4)], next: null },
    ]);
    const lots = await listInPages(s.read);
    expect(s.asked).toEqual([1]);
    expect(await all(lots!)).toEqual([[1, 2], [3], [4]]);
    expect(s.asked).toEqual([1, 2, 3]);
  });

  it('skips empty first pages to the first with manga, and says a list with none is empty', async () => {
    const s = server([{ entries: [], next: 2 }, { entries: [], next: 3 }, { entries: [entry(5)], next: null }]);
    const lots = await listInPages(s.read);
    expect(await all(lots!)).toEqual([[5]]);
    const empty = server([{ entries: [], next: 2 }, { entries: [], next: null }]);
    expect(await listInPages(empty.read)).toBeNull();
    expect(empty.asked).toEqual([1, 2]);
  });

  it('takes an older server’s whole list, with no next, as one page', async () => {
    const s = server([{ entries: [entry(1), entry(2)] }]);
    expect(await all((await listInPages(s.read))!)).toEqual([[1, 2]]);
    expect(s.asked).toEqual([1]);
  });

  it('fails where a later page can’t be read, after the pages before it', async () => {
    const s = server([{ entries: [entry(1)], next: 2 }]);
    const lots = await listInPages(s.read);
    const seen: number[][] = [];
    await expect((async () => {
      for await (const lot of lots!) seen.push(lot.map((e) => e.id));
    })()).rejects.toThrow('no page 2');
    expect(seen).toEqual([[1]]);
  });
});
