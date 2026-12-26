import JSZip from 'jszip';

/*
 * An EPUB made here, whose every line starts with a word of its own ("c2p5s3": chapter 2, paragraph 5,
 * sentence 3), so a test can read off the page exactly where the reader is.
 */

export const BOOK_TITLE = 'The Slow River';
export const CHAPTERS = 4;
const PARAGRAPHS = 14;

const WORDS = 'the slow river carried small boats past the quiet town while people on the bank talked about rain and bread'.split(' ');

function sentence(chapter: number, paragraph: number, n: number) {
  const from = (chapter + paragraph + n) % 9;
  return `c${chapter}p${paragraph}s${n} ${WORDS.slice(from, from + 10).join(' ')}.`;
}

/** A chapter's words as the app reads them: its heading, then its paragraphs. */
export function chapterWords(chapter: number, paragraphs = PARAGRAPHS): string[] {
  const words = [`Chapter ${chapter}`];
  for (let p = 1; p <= paragraphs; p += 1) {
    const lines = [1, 2, 3, 4].map((n) => sentence(chapter, p, n));
    words.push(lines.join(' '));
  }
  return words;
}

function chapterPage(chapter: number, paragraphs: number, opening: string) {
  const [heading, ...rest] = chapterWords(chapter, paragraphs);
  const body = opening + rest.map((words) => `<p>${words}</p>\n`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en"><head><title>Chapter ${chapter}</title></head>
<body><h1>${heading}</h1>
${body}</body></html>`;
}

/** `opening`: paragraphs of the test's own, before each chapter's. */
export async function makeEpub({ chapters = CHAPTERS, paragraphs = PARAGRAPHS, title = BOOK_TITLE, opening = '' } = {}): Promise<Buffer> {
  const numbers = Array.from({ length: chapters }, (_, i) => i + 1);
  const files = numbers.map((n) => `<item id="c${n}" href="c${n}.xhtml" media-type="application/xhtml+xml"/>`);
  const order = numbers.map((n) => `<itemref idref="c${n}"/>`);
  const contents = numbers.map((n) => `<li><a href="c${n}.xhtml">Chapter ${n}</a></li>`);

  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>
<rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  zip.file('book.opf', `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">breader-browser-tests</dc:identifier>
<dc:title>${title}</dc:title><dc:creator>A Writer</dc:creator><dc:language>en</dc:language></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${files.join('')}</manifest>
<spine>${order.join('')}</spine></package>`);
  zip.file('nav.xhtml', `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>
<body><nav epub:type="toc"><ol>${contents.join('')}</ol></nav></body></html>`);
  for (const n of numbers) zip.file(`c${n}.xhtml`, chapterPage(n, paragraphs, opening));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
