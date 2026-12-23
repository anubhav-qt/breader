/*
 * What a PDF may lean on without carrying it: how the letters of a Chinese, Japanese or Korean font
 * are numbered, and the two fonts of signs every reader is meant to have. Without the first, such a
 * PDF's words are missing from its text and its pages. Each comes from the app's own files, and only
 * once a PDF asks for it.
 */

type Urls = Record<string, string>;

const LETTERS: Urls = import.meta.glob('../../../node_modules/pdfjs-dist/cmaps/*.bcmap', { query: '?url', import: 'default', eager: true });
const SIGNS: Urls = import.meta.glob('../../../node_modules/pdfjs-dist/standard_fonts/Foxit{Symbol,Dingbats}.pfb', { query: '?url', import: 'default', eager: true });

/** Each file's address by its name: "UniJIS-UTF16-H.bcmap". */
function byName(urls: Urls): Map<string, string> {
  return new Map(Object.entries(urls).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1), url]));
}

const letters = byName(LETTERS);
const signs = byName(SIGNS);

async function bytesOf(files: Map<string, string>, name: string): Promise<Uint8Array> {
  const url = files.get(name);
  if (!url) throw new Error(`There is no ${name}.`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't load ${name}.`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Given to pdf.js as its CMapReaderFactory. */
export class LetterFiles {
  async fetch({ name }: { name: string }) {
    return { cMapData: await bytesOf(letters, `${name}.bcmap`), isCompressed: true };
  }
}

/** Given to pdf.js as its StandardFontDataFactory. It asks for the other standard fonts only where it may not use the device's own. */
export class SignFonts {
  fetch({ filename }: { filename: string }) {
    return bytesOf(signs, filename);
  }
}
