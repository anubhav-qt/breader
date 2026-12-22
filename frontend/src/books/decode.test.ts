import { describe, expect, it } from 'vitest';
import { decodeText } from './decode';

const FRENCH = 'Où est le café ? « Là-bas », répondit-elle, déçue.\r\nIl partit.';
const RUSSIAN = 'Все счастливые семьи похожи друг на друга, каждая несчастливая семья несчастлива по-своему.';

/** Text as UTF-16, `big` or little end first. */
function utf16(text: string, big: boolean): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < text.length; i += 1) view.setUint16(i * 2, text.charCodeAt(i), !big);
  return out;
}
const joined = (...parts: Array<Uint8Array | number[]>) => new Uint8Array(parts.flatMap((p) => [...p]));

/** Text in an encoding of one byte a letter, by reading every byte in it. */
function oneByte(text: string, label: string): Uint8Array {
  const letters = new Map<string, number>();
  for (let b = 255; b >= 0; b -= 1) letters.set(new TextDecoder(label).decode(new Uint8Array([b])), b);
  return new Uint8Array([...text].map((c) => letters.get(c)!));
}

describe('a text file’s words', () => {
  it('reads UTF-8, with its mark or none', () => {
    expect(decodeText(new TextEncoder().encode(FRENCH))).toBe(FRENCH);
    expect(decodeText(joined([0xef, 0xbb, 0xbf], new TextEncoder().encode(FRENCH)))).toBe(FRENCH);
    expect(decodeText(new Uint8Array())).toBe('');
  });

  it('reads UTF-16 either way round, with its mark or none', () => {
    for (const text of [FRENCH, RUSSIAN]) {
      expect(decodeText(joined([0xff, 0xfe], utf16(text, false)))).toBe(text);
      expect(decodeText(joined([0xfe, 0xff], utf16(text, true)))).toBe(text);
      expect(decodeText(utf16(text, false))).toBe(text);
      expect(decodeText(utf16(text, true))).toBe(text);
    }
  });

  it('reads an old Windows file of western Europe, curly quotes too', () => {
    expect(decodeText(oneByte(FRENCH, 'windows-1252'))).toBe(FRENCH);
    const german = 'Übermäßig schöne Grüße, „sagte“ er.';
    expect(decodeText(oneByte(german, 'windows-1252'))).toBe(german);
  });

  it('reads an old Russian, Japanese or Chinese file', () => {
    expect(decodeText(oneByte(RUSSIAN, 'windows-1251'))).toBe(RUSSIAN);
    // これは本です。
    expect(decodeText(new Uint8Array([0x82, 0xb1, 0x82, 0xea, 0x82, 0xcd, 0x96, 0x7b, 0x82, 0xc5, 0x82, 0xb7, 0x81, 0x42]))).toBe('これは本です。');
    // 这是我的书。
    expect(decodeText(new Uint8Array([0xd5, 0xe2, 0xca, 0xc7, 0xce, 0xd2, 0xb5, 0xc4, 0xca, 0xe9, 0xa1, 0xa3]))).toBe('这是我的书。');
  });

  it('keeps UTF-8 with a few broken bytes as UTF-8', () => {
    const whole = new TextEncoder().encode(`${RUSSIAN} é`);
    expect(decodeText(whole.slice(0, -1))).toBe(`${RUSSIAN} \ufffd`);
  });
});
