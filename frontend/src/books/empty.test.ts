import { describe, expect, it } from 'vitest';
import { isEmptyFile } from './empty';

describe('isEmptyFile', () => {
  it('finds a file of no bytes empty, whatever its format', async () => {
    expect(await isEmptyFile(new Blob([]), 'TXT')).toBe(true);
    expect(await isEmptyFile(new Blob([]), 'EPUB')).toBe(true);
    expect(await isEmptyFile(new Blob([]), 'PDF')).toBe(true);
  });

  it('finds a text file of only spaces and line breaks empty', async () => {
    expect(await isEmptyFile(new Blob([' \n\t\r\n  ']), 'TXT')).toBe(true);
    expect(await isEmptyFile(new Blob(['\n\n']), 'MD')).toBe(true);
  });

  it('keeps a text file with words', async () => {
    expect(await isEmptyFile(new Blob(['  a  ']), 'TXT')).toBe(false);
  });

  it('never reads a book file for spaces', async () => {
    expect(await isEmptyFile(new Blob(['   ']), 'EPUB')).toBe(false);
  });

  it('keeps a big text file without reading it', async () => {
    expect(await isEmptyFile(new Blob([' '.repeat(64 * 1024 + 1)]), 'TXT')).toBe(false);
  });
});
