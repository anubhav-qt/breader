// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { sanitize } from './sanitize';

/** What's left of some HTML, as elements to look at. */
function left(html: string): HTMLElement {
  const box = document.implementation.createHTMLDocument('').createElement('div');
  box.innerHTML = sanitize(html);
  return box;
}

/** Every way a page can fetch something as it draws, each asking for a file on someone else's site. */
const REMOTE = [
  '<img src="https://spy.test/a.png" alt="A map">',
  '<img src="HTTPS://spy.test/a.png">',
  '<img src=" https://spy.test/a.png">',
  '<img src="//spy.test/a.png">',
  '<img src="http://spy.test/a.png" srcset="https://spy.test/b.png 2x">',
  '<img src="data:image/png;base64,AA==" srcset="https://spy.test/b.png 2x">',
  '<picture><source srcset="https://spy.test/b.webp"><img alt=""></picture>',
  '<video src="https://spy.test/a.mp4" autoplay poster="https://spy.test/a.jpg"></video>',
  '<audio autoplay><source src="https://spy.test/a.mp3"><track src="https://spy.test/a.vtt"></audio>',
  '<table background="https://spy.test/a.png"><tr><td background="https://spy.test/b.png">x</td></tr></table>',
  '<p style="background: url(https://spy.test/a.png)">x</p>',
  '<style>p { background: url(https://spy.test/a.png) }</style><p>x</p>',
  '<link rel="stylesheet" href="https://spy.test/a.css"><p>x</p>',
  '<meta http-equiv="refresh" content="0;url=https://spy.test/"><p>x</p>',
  '<base href="https://spy.test/"><p>x</p>',
  '<iframe src="https://spy.test/"></iframe>',
  '<object data="https://spy.test/a.svg"></object><embed src="https://spy.test/a.svg">',
  '<input type="image" src="https://spy.test/a.png">',
  '<svg><image href="https://spy.test/a.png"/></svg>',
  '<svg><image xlink:href="https://spy.test/a.png"/></svg>',
  '<svg><use href="https://spy.test/a.svg#x"/></svg>',
  '<svg><filter id="f"><feImage href="https://spy.test/a.png"/></filter></svg>',
  '<svg><rect fill="url(https://spy.test/a.svg#x)" width="9" height="9"/></svg>',
  '<svg><rect stroke="url(//spy.test/a.svg#x)" width="9" height="9"/></svg>',
  '<svg><rect fill="u\\72l(https://spy.test/a.svg#x)" width="9" height="9"/></svg>',
  '<svg><rect filter="url(https://spy.test/a.svg#x)" width="9" height="9"/></svg>',
  '<svg><rect mask="image-set(\'https://spy.test/a.png\' 1x)" width="9" height="9"/></svg>',
  '<svg><rect clip-path="url(https://spy.test/a.svg#x)" width="9" height="9"/></svg>',
  '<svg><path marker-start="url(https://spy.test/a.svg#x)" d="M0 0"/></svg>',
  '<svg><image href="data:image/png;base64,AA=="><set attributeName="href" to="https://spy.test/a.png"/></image></svg>',
];

describe('sanitize', () => {
  it.each(REMOTE)('leaves no address to fetch from in %s', (html) => {
    expect(sanitize(html)).not.toContain('spy.test');
  });

  it('leaves a picture that was only elsewhere its words', () => {
    const img = left('<img src="https://spy.test/a.png" alt="A map">').querySelector('img');
    expect(img?.getAttribute('alt')).toBe('A map');
    expect(img?.hasAttribute('src')).toBe(false);
  });

  it('keeps the book’s own pictures', () => {
    const box = left(
      '<img src="blob:https://breader.test/1"><img src="data:image/png;base64,AA=="><svg><image href="blob:https://breader.test/2"/></svg>',
    );
    const [first, second] = box.querySelectorAll('img');
    expect(first.getAttribute('src')).toBe('blob:https://breader.test/1');
    expect(second.getAttribute('src')).toBe('data:image/png;base64,AA==');
    expect(box.querySelector('image')?.getAttribute('href')).toBe('blob:https://breader.test/2');
  });

  it('keeps web links, each in a tab of its own that knows nothing of the book', () => {
    const box = left('<a href="https://example.test/x">x</a><a href="mailto:a@b.test">y</a><svg><a xlink:href="https://example.test/z"><text>z</text></a></svg>');
    const [web, mail, drawn] = box.querySelectorAll('a');
    expect(web.getAttribute('href')).toBe('https://example.test/x');
    expect(mail.getAttribute('href')).toBe('mailto:a@b.test');
    expect(drawn.getAttribute('xlink:href')).toBe('https://example.test/z');
    for (const a of [web, mail, drawn]) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });

  it.each(['#/read/b1', '/admin', 'chapter2.html', '//example.test/x', 'blob:https://breader.test/1'])('makes a link to %s do nothing', (href) => {
    const a = left(`<a href="${href}" target="_top">x</a>`).querySelector('a');
    expect(a?.getAttribute('href')).toBe('#');
    expect(a?.hasAttribute('target')).toBe(false);
  });

  it('leaves a place that isn’t a link not one', () => {
    const place = left('<a id="s1-page9"></a>').querySelector('a');
    expect(place?.hasAttribute('href')).toBe(false);
  });

  it('runs no scripts', () => {
    const out = sanitize('<script>alert(1)</script><img src="x" onerror="alert(1)"><a href="javascript:alert(1)">x</a><svg onload="alert(1)"></svg>');
    expect(out).not.toMatch(/script|onerror|onload|alert/);
  });

  it('keeps places in the book, and no other data of the book’s', () => {
    const box = left('<a href="#" data-href="3#s3-note1">1</a><a href="#" data-href="nowhere">2</a><p data-para="7">x</p>');
    const [note, bad] = box.querySelectorAll('a');
    expect(note.getAttribute('data-href')).toBe('3#s3-note1');
    expect(bad.hasAttribute('data-href')).toBe(false);
    expect(box.querySelector('p')?.hasAttribute('data-para')).toBe(false);
  });

  it('keeps the ids places are known by, and none that could be the app’s', () => {
    const box = left('<p id="s3-note1">x</p><p id="root">y</p>');
    const [place, other] = box.querySelectorAll('p');
    expect(place.id).toBe('s3-note1');
    expect(other.hasAttribute('id')).toBe(false);
  });

  it('can’t wear the app’s looks or reach its controls', () => {
    const box = left('<div class="dialog scrim">x</div><dialog open="">Log in</dialog><label for="login-email">y</label><svg class="btn" overflow="visible"></svg>');
    expect(box.querySelector('[class], [for], [overflow], dialog')).toBeNull();
    expect(box.textContent).toContain('Log in');
  });
});
