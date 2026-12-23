import { beforeEach, describe, expect, it, vi } from 'vitest';

const kept = new Map<string, unknown>();
let room = true;
vi.mock('../../lib/store', () => ({
  store: {
    find: async (key: string) => kept.get(key) ?? null,
    set: async (key: string, value: unknown) => {
      kept.set(key, value);
      return room;
    },
    del: async (key: string) => void kept.delete(key),
  },
}));

const { READING } = await import('./book');
const { keepText, keptText, printOfFile } = await import('./keep');
const text = { sections: [], toc: [], words: 3, places: [], cuts: [], readable: true, plain: true };

describe('a PDF’s text kept on this device', () => {
  beforeEach(() => {
    kept.clear();
    room = true;
  });

  it('comes back as it was', async () => {
    await keepText('a', text);
    expect(await keptText('a')).toEqual(text);
    expect(await keptText('b')).toBeNull();
  });

  it('isn’t given once PDFs are read another way', async () => {
    kept.set('pdf-text:a', { reading: READING - 1, text });
    expect(await keptText('a')).toBeNull();
  });

  it('is known by the file’s every byte', async () => {
    const file = (last: number) => new Uint8Array([...new Array(2000).fill(7), last]).buffer;
    expect(await printOfFile(file(1))).toBe(await printOfFile(file(1)));
    expect(await printOfFile(file(1))).not.toBe(await printOfFile(file(2)));
  });

  it('goes, the oldest first, when there are many', async () => {
    for (let n = 0; n < 21; n++) await keepText(`book${n}`, text);
    expect(await keptText('book0')).toBeNull();
    expect(await keptText('book1')).not.toBeNull();
    await keepText('book1', text);
    await keepText('one more', text);
    expect(await keptText('book1')).not.toBeNull();
    expect(await keptText('book2')).toBeNull();
  });

  it('isn’t held in memory when the disk is full', async () => {
    room = false;
    await keepText('a', text);
    expect(kept.has('pdf-text:a')).toBe(false);
  });
});
