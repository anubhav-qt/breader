// @vitest-environment jsdom
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseEpub } from './epub';

const PIXEL = 'data:image/png;base64,iVBORw0KGgo=';

/** A small EPUB with these chapters (ch1.xhtml, ch2.xhtml...) and one picture, pics/a.png. */
async function epubOf(...chapters: string[]): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>');
  const items = chapters.map((_, i) => `<item id="c${i + 1}" href="ch${i + 1}.xhtml" media-type="application/xhtml+xml"/>`);
  const refs = chapters.map((_, i) => `<itemref idref="c${i + 1}"/>`);
  zip.file(
    'OPS/book.opf',
    `<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Test</dc:title></metadata>
     <manifest>${items.join('')}<item id="p" href="pics/a.png" media-type="image/png"/><item id="n" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest>
     <spine>${refs.join('')}</spine></package>`,
  );
  zip.file('OPS/nav.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><body><nav><ol><li><a href="ch2.xhtml#part">Part</a></li></ol></nav></body></html>');
  zip.file('OPS/pics/a.png', new Uint8Array([1, 2, 3]));
  chapters.forEach((body, i) => {
    zip.file(
      `OPS/ch${i + 1}.xhtml`,
      `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:xlink="http://www.w3.org/1999/xlink"><body>${body}</body></html>`,
    );
  });
  return zip.generateAsync({ type: 'arraybuffer' });
}

/** A chapter as the reader shows it. */
function shown(html: string): HTMLElement {
  const box = document.implementation.createHTMLDocument('').createElement('div');
  box.innerHTML = html;
  return box;
}

describe('parseEpub', () => {
  beforeAll(() => {
    let made = 0;
    vi.stubGlobal('URL', Object.assign(URL, {
      createObjectURL: () => `blob:https://breader.test/${(made += 1)}`,
      revokeObjectURL: () => {},
    }));
  });
  afterAll(() => vi.unstubAllGlobals());

  it('keeps a Japanese word’s reading out of the words, to show over it', async () => {
    const book = await parseEpub(await epubOf('<p>彼は<ruby>弱虫<rt>よわむし</rt></ruby>だ。</p>'), 'Test');
    const page = shown(book.sections[0].html);
    expect(page.textContent).toBe('彼は弱虫だ。');
    expect(page.querySelector('rt')?.getAttribute('data-reading')).toBe('よわむし');
    expect(book.words).toBe(3);
  });

  it('shows the book’s own pictures, and those it keeps on a web site from there', async () => {
    const book = await parseEpub(
      await epubOf(
        `<img src="pics/a.png" class="btn"/><img src="${PIXEL}"/><img src="https://pics.test/b.png"/><img src="//pics.test/c.png"/><img src="gone.png"/>
         <svg xmlns="http://www.w3.org/2000/svg"><image xlink:href="pics/a.png"/><image href="${PIXEL}"/><image href="https://pics.test/d.png"/></svg>`,
      ),
      'x',
    );
    const page = shown(book.sections[0].html);
    const pictures = Array.from(page.querySelectorAll('img'), (img) => img.getAttribute('src'));
    expect(pictures).toEqual(['blob:https://breader.test/1', PIXEL, 'https://pics.test/b.png', '//pics.test/c.png', null]);
    const drawn = Array.from(page.querySelectorAll('image'), (im) => im.getAttribute('href'));
    expect(drawn).toEqual(['blob:https://breader.test/1', PIXEL, 'https://pics.test/d.png']);
    expect(page.querySelector('[class]')).toBeNull();
  });

  it('has the cover it names, or else its first real picture', async () => {
    const zip = await JSZip.loadAsync(await epubOf('<p>x</p>'));
    const opf = await zip.file('OPS/book.opf')!.async('string');
    zip.file('OPS/book.opf', opf.replace('id="p" ', 'id="p" properties="cover-image" '));
    const named = await parseEpub(await zip.generateAsync({ type: 'arraybuffer' }), 'x');
    expect([named.cover?.size, named.cover?.type]).toEqual([3, 'image/png']);

    const unnamed = await JSZip.loadAsync(await epubOf('<img src="pics/a.png"/><p>x</p>'));
    expect((await parseEpub(await unnamed.generateAsync({ type: 'arraybuffer' }), 'x')).cover).toBeUndefined();
    unnamed.file('OPS/pics/a.png', new Uint8Array(9000));
    expect((await parseEpub(await unnamed.generateAsync({ type: 'arraybuffer' }), 'x')).cover?.size).toBe(9000);
  });

  it('jumps between its chapters and notes, and opens web links apart', async () => {
    const book = await parseEpub(
      await epubOf(
        '<p id="top"><a href="ch2.xhtml#part">1</a> <a href="#top">2</a> <a href="https://example.test/">3</a> <a href="gone.xhtml">4</a></p>',
        '<p id="part">Here</p>',
      ),
      'x',
    );
    const [note, up, web, gone] = shown(book.sections[0].html).querySelectorAll('a');
    expect([note.getAttribute('href'), note.getAttribute('data-href')]).toEqual(['#', '1#s1-part']);
    expect(up.getAttribute('data-href')).toBe('0#s0-top');
    expect([web.getAttribute('href'), web.getAttribute('target'), web.getAttribute('rel')]).toEqual(['https://example.test/', '_blank', 'noopener noreferrer']);
    expect([gone.getAttribute('href'), gone.getAttribute('data-href')]).toEqual(['#', null]);
    expect(shown(book.sections[1].html).querySelector('p')?.id).toBe('s1-part');
    expect(book.toc).toEqual([{ title: 'Part', level: 0, section: 1, anchor: 's1-part' }]);
  });

  it('raises a note’s mark, and nothing else that’s a number', async () => {
    const note = (text: string, more = '') => `<a href="ch2.xhtml#part"${more}>${text}</a>`;
    const book = await parseEpub(
      await epubOf(
        `<p>It rained.${note('1')} He said so${note('[2]')} ${note('3', ' role="doc-noteref"')}</p>
         <p>Raised already<sup>${note('4')}</sup> and${note('<sup>5</sup>')}.</p>
         <p>Rain, ${note('42')}, 43 and chapter ${note('7')} or part${note('two')}</p><p>${note('8')} The note.</p>`,
        '<p id="part">Here</p>',
      ),
      'x',
    );
    const page = shown(book.sections[0].html);
    expect([...page.querySelectorAll('sup')].map((s) => s.textContent)).toEqual(['1', '[2]', '3', '4', '5']);
    expect(page.querySelector('p')?.textContent).toBe('It rained.1 He said so[2] 3');
  });
});

/** A small EPUB with one chapter, and what its files say beside it. */
async function saying(said: { encryption?: string; lang?: string; spine?: string; html?: string }): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>');
  if (said.encryption) zip.file('META-INF/encryption.xml', said.encryption);
  let lang = '';
  if (said.lang) lang = `<dc:language>${said.lang}</dc:language>`;
  zip.file('book.opf', `<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Test</dc:title>${lang}</metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine ${said.spine ?? ''}><itemref idref="c"/></spine></package>`);
  zip.file('c.xhtml', said.html ?? '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hello</p></body></html>');
  return zip.generateAsync({ type: 'arraybuffer' });
}

const encrypted = (method: string, file: string) =>
  `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="${method}"/><enc:CipherData><enc:CipherReference URI="${file}"/></enc:CipherData></enc:EncryptedData></encryption>`;

describe('what an EPUB says of itself', () => {
  it('is locked when its shop encrypted more than its fonts', async () => {
    const aes = 'http://www.w3.org/2001/04/xmlenc#aes128-cbc';
    await expect(parseEpub(await saying({ encryption: encrypted(aes, 'c.xhtml') }), 'x')).rejects.toThrow('This book is locked by its shop.');
    await expect(parseEpub(await saying({ encryption: encrypted('http://www.idpf.org/2008/embedding', 'fonts/a') }), 'x')).resolves.toBeTruthy();
    await expect(parseEpub(await saying({ encryption: encrypted(aes, 'fonts/a.otf') }), 'x')).resolves.toBeTruthy();
  });

  it('gives its language where that’s a code, and which way its pages and words go', async () => {
    const arabic = await parseEpub(await saying({ lang: 'ar_EG', spine: 'page-progression-direction="rtl"', html: '<html xmlns="http://www.w3.org/1999/xhtml" dir="RTL"><body><p>Hello</p></body></html>' }), 'x');
    expect(arabic.lang).toBe('ar-EG');
    expect(arabic.turnsLeftward).toBe(true);
    expect(arabic.sections[0].dir).toBe('rtl');
    for (const lang of ['English', 'und', '']) expect((await parseEpub(await saying({ lang }), 'x')).lang).toBeUndefined();
    const plain = await parseEpub(await saying({ lang: 'fr' }), 'x');
    expect(plain.lang).toBe('fr');
    expect(plain.turnsLeftward).toBe(false);
    expect(plain.sections[0].dir).toBeUndefined();
  });
});
