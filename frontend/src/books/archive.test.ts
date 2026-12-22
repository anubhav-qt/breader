import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { BookTooBig, LIMITS, openArchive, type Limits } from './archive';
import { listZip, readEntry } from './zip';

const KB = 1024;
const small: Limits = { files: 20, text: 100 * KB, texts: 250 * KB, picture: 200 * KB, spare: 500 * KB };

async function zipOf(files: Record<string, string | Uint8Array>): Promise<ArrayBuffer> {
  const zip = new JSZip();
  for (const [path, data] of Object.entries(files)) zip.file(path, data);
  return zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
}

/** The same zip, saying each file in it unpacks to one byte. */
function lying(data: ArrayBuffer): ArrayBuffer {
  const out = data.slice(0);
  const view = new DataView(out);
  for (let i = 0; i + 30 < out.byteLength; i++) {
    const mark = view.getUint32(i, true);
    if (mark === 0x04034b50) view.setUint32(i + 22, 1, true);
    if (mark === 0x02014b50) view.setUint32(i + 24, 1, true);
  }
  return out;
}

describe('a book’s archive', () => {
  it('says a file that’s no archive is broken, in a reader’s words', async () => {
    await expect(openArchive(new Blob(['not a book']), small)).rejects.toThrow('This file is broken, so it can’t be opened.');
  });

  it('gives its files whole, words in any script and pictures alike', async () => {
    const picture = Uint8Array.from({ length: 90_000 }, (_, i) => (i * 7919) % 251);
    const zip = await openArchive(await zipOf({ 'a/one.xhtml': '\uFEFF<p>Ça, 結奈 and 🎏</p>', 'pic.png': picture }), small);
    expect(await zip.text('a/one.xhtml')).toBe('<p>Ça, 結奈 and 🎏</p>');
    expect(await zip.picture('pic.png')).toEqual(picture);
    expect(await zip.text('gone')).toBeUndefined();
    expect(zip.paths).toEqual(['a/one.xhtml', 'pic.png']);
  });

  it('stops at a file that unpacks past the limit, whatever its header says', async () => {
    const bomb = await zipOf({ 'a.xhtml': 'x'.repeat(100 * KB + 1), 'b.png': new Uint8Array(200 * KB + 1) });
    expect(bomb.byteLength).toBeLessThan(2 * KB);
    for (const data of [bomb, lying(bomb)]) {
      const zip = await openArchive(data, small);
      await expect(zip.text('a.xhtml')).rejects.toThrow(BookTooBig);
      await expect(zip.picture('b.png')).rejects.toThrow(BookTooBig);
    }
  });

  it('stops once many files together are past it, text and all', async () => {
    const pages = Object.fromEntries(Array.from({ length: 3 }, (_, i) => [`${i}.xhtml`, 'x'.repeat(90 * KB)]));
    const zip = await openArchive(await zipOf(pages), small);
    await zip.text('0.xhtml');
    await zip.text('1.xhtml');
    await expect(zip.text('2.xhtml')).rejects.toThrow(BookTooBig);

    const pictures = Object.fromEntries(Array.from({ length: 3 }, (_, i) => [`${i}.png`, new Uint8Array(190 * KB)]));
    const album = await openArchive(await zipOf(pictures), small);
    await album.picture('0.png');
    await album.picture('1.png');
    await expect(album.picture('2.png')).rejects.toThrow(BookTooBig);
  });

  it('has room for as many pictures as the file really holds', async () => {
    const noise = () => crypto.getRandomValues(new Uint8Array(60 * KB));
    const pictures = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`${i}.jpg`, noise()]));
    const zip = await openArchive(await zipOf(pictures), { ...small, spare: 10 * KB });
    for (const path of zip.paths) expect((await zip.picture(path))?.length).toBe(60 * KB);
  });

  it('refuses one with more files than any book', async () => {
    const files = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`${i}`, '']));
    await expect(openArchive(await zipOf(files), small)).rejects.toThrow(BookTooBig);
  });

  it('lets the longest novels through: 14 million words in 2,300 chapters', () => {
    const words = 14_000_000;
    expect(LIMITS.texts).toBeGreaterThan(words * 8 * 2);
    expect(LIMITS.text).toBeGreaterThan((words * 8) / 2300 * 100);
    expect(LIMITS.files).toBeGreaterThan(2300 * 10);
  });
});

describe('a comic’s page, read in place', () => {
  it('stops at one that unpacks past the limit', async () => {
    const data = lying(await zipOf({ '1.png': new Uint8Array(300 * KB) }));
    const blob = new Blob([data]);
    const [page] = await listZip(blob);
    await expect(readEntry(blob, page, 'image/png', 200 * KB)).rejects.toThrow(BookTooBig);
    expect((await readEntry(blob, page, 'image/png', 300 * KB)).size).toBe(300 * KB);
  });
});
