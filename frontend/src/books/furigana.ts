/*
 * A Japanese word's reading, set over it in small letters: <ruby>弱虫<rt>よわむし</rt></ruby>. As a
 * book is opened each reading becomes an attribute, which reader.css draws in the same place. The
 * book's words are then only its own: found by search, counted and lit once. The voice says the
 * reading in the word's place.
 */

const READING = 'data-reading';

/** Takes the readings out of a page's words. */
export function readingsAside(page: Document) {
  // What stands around a reading where it can't be drawn above: 弱虫(よわむし).
  for (const rp of Array.from(page.getElementsByTagNameNS('*', 'rp'))) rp.remove();
  for (const rt of Array.from(page.getElementsByTagNameNS('*', 'rt'))) {
    const reading = (rt.textContent ?? '').trim();
    rt.textContent = '';
    if (reading) rt.setAttribute(READING, reading);
  }
}

/** A stretch of a text, and how to say it. */
export interface Reading {
  start: number;
  end: number;
  say: string;
}

/** Kana alone says how a word sounds: a dot over each letter only stresses it. */
const SOUNDS = /^[\p{Script=Hiragana}\p{Script=Katakana}ー\s]+$/u;

/** The readings in a block, by the letters of its text they stand over. */
export function readingsIn(block: Element): Reading[] {
  const out: Reading[] = [];
  let at = 0;
  let word = 0;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text) {
      at += node.data.length;
    } else if (node instanceof Element && node.localName === 'ruby') {
      word = at;
    } else if (node instanceof Element && node.localName === 'rt') {
      const say = node.getAttribute(READING) ?? '';
      const last = out[out.length - 1];
      if (!SOUNDS.test(say)) {
        word = at;
      } else if (at > word) {
        out.push({ start: word, end: at, say });
        word = at;
      } else if (last?.end === at) {
        // Two readings after the whole word, each for a part of it: 東京 とう きょう.
        last.say += say;
      }
    }
  }
  return out;
}

/** The readings of a part of a block, from `start` to `end`, as they stand in it. A word cut in two has none. */
export function readingsWithin(readings: Reading[], start: number, end: number): Reading[] {
  const own = readings.filter((r) => r.start >= start && r.end <= end);
  return own.map((r) => ({ start: r.start - start, end: r.end - start, say: r.say }));
}

/** A text with some of its stretches said another way. None of them overlap. */
export function saidAs(text: string, readings: Reading[]): string {
  let out = '';
  let from = 0;
  for (const r of [...readings].sort((a, b) => a.start - b.start)) {
    out += text.slice(from, r.start) + r.say;
    from = r.end;
  }
  return out + text.slice(from);
}
