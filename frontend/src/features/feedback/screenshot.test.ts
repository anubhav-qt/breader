// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { takeScreenshot } from './screenshot';

/*
 * What the page's copy holds. Whether it looks like the page is e2e/tests/screenshot.spec.ts's to
 * say, in real browsers: nothing is drawn here.
 */

/** What the browser was given to draw, and what it was asked to fetch. */
let drawn = '';
const fetched = vi.fn();
/** When each drawing on a canvas was made. */
let drawnAt: number[] = [];

const EMPTY = 'data:image/svg+xml,';

class FakeImage {
  src = '';
  decode = async () => {
    drawn = new TextDecoder().decode(Uint8Array.from(atob(this.src.split(',')[1]), (letter) => letter.charCodeAt(0)));
  };
}

beforeEach(() => {
  drawnAt = [];
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('fetch', fetched.mockReset().mockRejectedValue(new TypeError('Refused')));
  vi.stubGlobal('matchMedia', (asked: string) => ({ matches: asked.includes('dark') }));
  vi.stubGlobal('CSS', { highlights: new Map() });
  vi.stubGlobal('SVGImageElement', class {});
  vi.stubGlobal('CSSFontFaceRule', class {});
  Object.assign(document, { fonts: [], getAnimations: () => [] });
  const context = { drawImage: () => { drawnAt.push(performance.now()); } } as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) => done(new Blob(['x'], { type })));
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(400);
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(300);
  // jsdom's sheets don't say which <style> they come from.
  const sheets = () => [...document.querySelectorAll('style')].map((ownerNode) => ({ href: null, ownerNode, cssRules: [] }));
  vi.spyOn(document, 'styleSheets', 'get').mockImplementation(() => sheets() as unknown as StyleSheetList);
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

afterEach(() => {
  document.documentElement.removeAttribute('data-theme');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Takes the page with this in it, and gives the copy that was drawn. */
async function copyOf(body: string, prepare = () => {}): Promise<Document> {
  document.body.innerHTML = body;
  prepare();
  expect((await takeScreenshot()).type).toBe('image/webp');
  const copy = new DOMParser().parseFromString(drawn, 'image/svg+xml');
  expect(copy.querySelector('parsererror')).toBeNull();
  return copy;
}

const styleOf = (copy: Document) => copy.querySelector('style')!.textContent!;

/** An img on the screen with a picture in it, which `write` gives back from a canvas. */
function showing(img: HTMLImageElement, write: () => void) {
  img.getBoundingClientRect = () => new DOMRect(10, 10, 100, 50);
  vi.spyOn(img, 'naturalWidth', 'get').mockReturnValue(200);
  vi.spyOn(img, 'naturalHeight', 'get').mockReturnValue(100);
  vi.spyOn(img, 'currentSrc', 'get').mockReturnValue(img.src);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementationOnce((done) => {
    write();
    done(new Blob(['pixels'], { type: 'image/png' }));
  });
}

describe('takeScreenshot', () => {
  it('copies the page at the window’s size, with its theme and none of its scripts', async () => {
    document.documentElement.dataset.theme = 'dark';
    const copy = await copyOf('<p>Hello &amp; <b>goodbye</b></p><script>window.ran = true</script>');
    const svg = copy.documentElement;
    expect([svg.getAttribute('width'), svg.getAttribute('height'), svg.getAttribute('data-theme')]).toEqual(['400', '300', 'dark']);
    expect(copy.querySelector('p')!.textContent).toBe('Hello & goodbye');
    expect(copy.querySelector('script, head')).toBeNull();
  });

  it('draws a book with letters XML may not hold', async () => {
    const copy = await copyOf('<p></p>', () => { document.querySelector('p')!.textContent = 'one\u000Ctwo\u0001'; });
    expect(copy.querySelector('p')!.textContent).toBe('onetwo');
  });

  it('keeps what’s typed and ticked', async () => {
    const copy = await copyOf('<input value="before"><input type="checkbox"><textarea></textarea>', () => {
      const [words, tick] = document.querySelectorAll('input');
      words.value = 'the "slow" river';
      tick.checked = true;
      document.querySelector('textarea')!.value = '<b>';
    });
    const [words, tick] = copy.querySelectorAll('input');
    expect(words.getAttribute('value')).toBe('the "slow" river');
    expect(tick.hasAttribute('checked')).toBe(true);
    expect(copy.querySelector('textarea')!.textContent).toBe('<b>');
  });

  it('stops a scrolled box where the page has it, and no other', async () => {
    const copy = await copyOf('<main><p>One</p></main><aside><p>Two</p></aside>', () => {
      document.querySelector('main')!.scrollTop = 230.5;
    });
    const stops = copy.querySelectorAll('.shot-stop');
    expect(stops).toHaveLength(1);
    expect(stops[0].parentElement!.localName).toBe('main');
    expect(stops[0].getAttribute('style')).toMatch(/top: 230.5px/);
  });

  it('answers each @media for the page, as a picture has no pointer or theme', async () => {
    document.head.innerHTML = '<style>@media (prefers-color-scheme: dark) { p { color: white } } @media (hover: hover) { p { color: red } }</style>';
    const style = styleOf(await copyOf('<p>Hi</p>'));
    expect(style).toContain('@media all { p { color: white } }');
    expect(style).toContain('@media not all { p { color: red } }');
  });

  it('keeps the field being typed in lit', async () => {
    document.head.innerHTML = '<style>input:focus { color: red } input:focus-visible { color: blue }</style>';
    const copy = await copyOf('<input>', () => document.querySelector('input')!.focus());
    expect(copy.querySelector('input')!.hasAttribute('data-shot-focus')).toBe(true);
    expect(styleOf(copy)).toContain('input[data-shot-focus] {');
    expect(styleOf(copy)).toContain('input[data-shot-focus-visible] {');
  });

  it('keeps words lit as they’re read aloud, through a tag among them', async () => {
    document.head.innerHTML = '<style>::highlight(narrate) { color: red }</style>';
    const copy = await copyOf('<p>The slow <i>river</i> ran on.</p><p>Later</p>', () => {
      const [first, , last] = document.querySelector('p')!.childNodes;
      const words = document.createRange();
      words.setStart(first, 4);
      words.setEnd(last, 4);
      (CSS.highlights as unknown as Map<string, Range[]>).set('narrate', [words]);
    });
    const lit = [...copy.querySelectorAll('[data-shot-lit="narrate"]')].map((el) => el.textContent);
    expect(lit).toEqual(['slow ', 'river', ' ran']);
    expect(copy.querySelector('p')!.textContent).toBe('The slow river ran on.');
    expect(styleOf(copy)).toContain('[data-shot-lit="narrate"] {');
  });

  it('keeps the words already said lit over their sentence, whichever was lit first', async () => {
    const copy = await copyOf('<p>The slow river ran.</p>', () => {
      const words = document.querySelector('p')!.firstChild!;
      const lit = (from: number, to: number, priority: number) => {
        const range = document.createRange();
        range.setStart(words, from);
        range.setEnd(words, to);
        return Object.assign([range], { priority });
      };
      const highlights = CSS.highlights as unknown as Map<string, Range[]>;
      highlights.set('narrate-said', lit(0, 8, 1));
      highlights.set('narrate', lit(0, 14, 0));
    });
    const sentence = [...copy.querySelectorAll('[data-shot-lit="narrate"]')];
    expect(sentence.map((el) => el.textContent)).toEqual(['The slow', ' river']);
    const said = [...copy.querySelectorAll('[data-shot-lit="narrate-said"]')];
    expect(said.map((el) => el.textContent)).toEqual(['The slow']);
    expect(said[0].parentElement).toBe(sentence[0]);
    expect(copy.querySelector('p')!.textContent).toBe('The slow river ran.');
  });

  it('draws a book whose tags carry names a picture can’t', async () => {
    const copy = await copyOf('<p epub:type="note" xlink:href="#a" @click="b" 1st="c" class="d">Hi</p><svg><use xlink:href="#e"></use></svg>');
    const kept = [...copy.querySelector('p')!.attributes].map((a) => a.name);
    expect(kept).toEqual(['class']);
    // A drawing's own has its namespace with it, whatever the prefix.
    expect(copy.querySelector('use')!.getAttributeNS('http://www.w3.org/1999/xlink', 'href')).toBe('#e');
  });

  it('writes in a picture on the screen, and only an empty box for one off it', async () => {
    const copy = await copyOf('<img src="/here.png" srcset="/big.png 2x" loading="lazy"><img src="/below.png">', () => {
      showing(document.querySelector('img')!, () => {});
    });
    const [here, below] = copy.querySelectorAll('img');
    expect(here.getAttribute('src')).toBe(`data:image/png;base64,${btoa('pixels')}`);
    // Safari draws without the pictures it isn't told to wait for.
    expect(here.getAttribute('decoding')).toBe('sync');
    expect(here.hasAttribute('srcset') || here.hasAttribute('loading')).toBe(false);
    expect(below.getAttribute('src')).toContain(EMPTY);
    expect(fetched).not.toHaveBeenCalled();
  });

  it('leaves a box for a picture its site keeps to itself, and is taken all the same', async () => {
    const copy = await copyOf('<img src="https://else.example/cover.png">', () => {
      showing(document.querySelector('img')!, () => { throw new DOMException('Tainted', 'SecurityError'); });
    });
    expect(copy.querySelector('img')!.getAttribute('src')).toContain(EMPTY);
    expect(fetched).toHaveBeenCalledWith('https://else.example/cover.png', expect.anything());
  });

  it('gives the copy a moment between its first drawing and the one that’s kept', async () => {
    await copyOf('<p>Hi</p>');
    expect(drawnAt).toHaveLength(2);
    expect(drawnAt[1] - drawnAt[0]).toBeGreaterThan(40);
  });

  it('changes nothing on the page itself', async () => {
    const body = '<main><p>One</p><img src="/a.png"><input></main>';
    await copyOf(body, () => { document.querySelector('main')!.scrollTop = 40; });
    expect(document.body.innerHTML).toBe(body);
    expect(document.querySelector('main')!.scrollTop).toBe(40);
  });
});
