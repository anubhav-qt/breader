import { afterEach, describe, expect, it, vi } from 'vitest';
import { LetterFiles, SignFonts } from './pdfFiles';

/** Answers every address asked for with one byte, and keeps the addresses. */
function serve(ok = true): string[] {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    return { ok, arrayBuffer: async () => new Uint8Array([7]).buffer };
  });
  return asked;
}

afterEach(() => vi.unstubAllGlobals());

describe('what a PDF leans on', () => {
  it('comes from the app’s own files: letters’ numbers for Chinese, Japanese and Korean', async () => {
    const asked = serve();
    for (const name of ['UniJIS-UTF16-H', 'UniGB-UCS2-H', 'UniKS-UTF16-H', 'Adobe-Japan1-UCS2']) {
      expect(await new LetterFiles().fetch({ name })).toEqual({ cMapData: new Uint8Array([7]), isCompressed: true });
      expect(asked.pop()).toContain(`${name}.bcmap`);
    }
  });

  it('and the two fonts of signs', async () => {
    const asked = serve();
    expect(await new SignFonts().fetch({ filename: 'FoxitSymbol.pfb' })).toEqual(new Uint8Array([7]));
    expect(await new SignFonts().fetch({ filename: 'FoxitDingbats.pfb' })).toEqual(new Uint8Array([7]));
    expect(asked).toHaveLength(2);
  });

  it('is an error when there’s none or it won’t load, never an empty file', async () => {
    serve();
    await expect(new LetterFiles().fetch({ name: 'Nothing' })).rejects.toThrow('There is no Nothing.bcmap.');
    serve(false);
    await expect(new LetterFiles().fetch({ name: 'UniJIS-UTF16-H' })).rejects.toThrow('Couldn\'t load');
  });
});
