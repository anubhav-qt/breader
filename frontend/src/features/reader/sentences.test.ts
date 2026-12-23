import { describe, expect, it } from 'vitest';
import { sentencesIn } from './sentences';

/*
 * Sentences in the languages added with Phonon's ten newer models. English, French, German, Spanish
 * and Portuguese go by the first rules (narration.test.ts).
 */

/** The sentences found in a language, as text without the spaces around them. */
const split = (text: string, lang?: string) => sentencesIn(text, 0, lang).map(([a, b]) => text.slice(a, b).trim());

describe('Japanese', () => {
  it('ends a sentence at its own marks, with no space after them', () => {
    expect(split('家は静かだった。時計が鳴る！誰だろう？朝だ。', 'ja')).toEqual(['家は静かだった。', '時計が鳴る！', '誰だろう？', '朝だ。']);
  });

  it('does so whatever language the book is said to be in', () => {
    expect(split('家は静かだった。時計が鳴る。')).toEqual(['家は静かだった。', '時計が鳴る。']);
    expect(split('房子很安静。钟在响。', 'zh')).toEqual(['房子很安静。', '钟在响。']);
  });

  it('goes on after speech closed before a particle', () => {
    expect(split('「行くの？」と彼は言った。雨だった。', 'ja')).toEqual(['「行くの？」と彼は言った。', '雨だった。']);
    expect(split('「だめだ！」、彼は叫んだ。', 'ja')).toEqual(['「だめだ！」、彼は叫んだ。']);
    expect(split('誰だ？と思った。', 'ja')).toEqual(['誰だ？と思った。']);
  });

  it('keeps the closing bracket with its sentence', () => {
    expect(split('「もう遅い。」彼は立った。', 'ja')).toEqual(['「もう遅い。」', '彼は立った。']);
  });

  it('ends one at a Latin ! or ? after a Japanese letter', () => {
    expect(split('本当?うそだ!行こう。', 'ja')).toEqual(['本当?', 'うそだ!', '行こう。']);
  });

  it('cuts a long sentence at its last comma in time', () => {
    const half = `${'雨が窓を流れていた'.repeat(6)}、`;
    const text = `${half}${half}家は静かだった。`;
    expect(split(text, 'ja')).toEqual([half, `${half}家は静かだった。`]);
  });

  it('cuts one with no comma where a word starts', () => {
    const text = `${'雨が窓を流れて家は静かで'.repeat(12)}。`;
    const parts = split(text, 'ja');
    expect(parts.join('')).toBe(text);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(90);
    for (const part of parts.slice(1)) expect(part).toMatch(/^[^ぁ-ゖ]/);
  });
});

describe('Hindi', () => {
  it('ends a sentence at its own full stop, spaced or not', () => {
    expect(split('घर में सन्नाटा था। वह रुकी।फिर कोई बोला॥', 'hi')).toEqual(['घर में सन्नाटा था।', 'वह रुकी।', 'फिर कोई बोला॥']);
  });

  it('keeps a title with the name after it', () => {
    expect(split('डॉ. वर्मा आए। श्री. के. एल. शर्मा भी आए।', 'hi')).toEqual(['डॉ. वर्मा आए।', 'श्री. के. एल. शर्मा भी आए।']);
  });
});

describe('Arabic', () => {
  it('ends a sentence at its question mark', () => {
    expect(split('هل سمعت ذلك؟ لا. اجلس!', 'ar')).toEqual(['هل سمعت ذلك؟', 'لا.', 'اجلس!']);
  });

  it('keeps a title of one letter with the name after it', () => {
    expect(split('وصل د. أحمد مساءً. ثم جلس.', 'ar')).toEqual(['وصل د. أحمد مساءً.', 'ثم جلس.']);
  });

  it('cuts a long sentence at its own comma', () => {
    const half = `${'كان البيت هادئًا '.repeat(8).trim()}،`;
    const parts = split(`${half} ${half} ثم جلس.`, 'ar');
    expect(parts).toEqual([half, `${half} ثم جلس.`]);
  });
});

describe('Korean', () => {
  it('ends a sentence at a full stop and a space', () => {
    expect(split('집은 조용했다. 시계가 울렸다. “누구세요?” 그녀가 물었다.', 'ko')).toEqual(['집은 조용했다.', '시계가 울렸다.', '“누구세요?”', '그녀가 물었다.']);
  });

  it('goes on after speech closed before a particle', () => {
    expect(split('“이리 와.”라고 그녀가 말했다.', 'ko')).toEqual(['“이리 와.”라고 그녀가 말했다.']);
  });

  it('keeps a date written with full stops whole', () => {
    expect(split('1898. 5. 3. 아침이었다.', 'ko')).toEqual(['1898. 5. 3.', '아침이었다.']);
  });

  it('cuts sooner than Latin letters, as each is a syllable', () => {
    const parts = split(`${'조용한 집에 비가 내렸고 '.repeat(20)}끝났다.`, 'ko');
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(110);
  });
});

describe('Italian, Dutch, Finnish, Norwegian, Polish and Swedish', () => {
  it('go on before a small letter: a date, a short form, speech and who said it', () => {
    expect(split('Den 3. mai 1898 regnet det. Hun ventet.', 'no')).toEqual(['Den 3. mai 1898 regnet det.', 'Hun ventet.']);
    expect(split('3. toukokuuta satoi. Hän odotti.', 'fi')).toEqual(['3. toukokuuta satoi.', 'Hän odotti.']);
    expect(split('Hon läste, t.ex. sagor. Det regnade.', 'sv')).toEqual(['Hon läste, t.ex. sagor.', 'Det regnade.']);
    expect(split('«Kom hit!» sa hun. Han kom.', 'no')).toEqual(['«Kom hit!» sa hun.', 'Han kom.']);
    expect(split('— Chodź! — zawołał. Poszła.', 'pl')).toEqual(['— Chodź! — zawołał.', 'Poszła.']);
  });

  it('keep a short form with the name or number after it', () => {
    expect(split('Il sig. Rossi e la dott.ssa Bianchi. Poi via.', 'it')).toEqual(['Il sig. Rossi e la dott.ssa Bianchi.', 'Poi via.']);
    expect(split('Dhr. Jansen en mevr. De Vries, d.w.z. Anna. Klaar.', 'nl')).toEqual(['Dhr. Jansen en mevr. De Vries, d.w.z. Anna.', 'Klaar.']);
    expect(split('O godz. 10 przy ul. Długiej, u prof. Nowaka. Koniec.', 'pl')).toEqual(['O godz. 10 przy ul. Długiej, u prof. Nowaka.', 'Koniec.']);
    expect(split('Kl. 10 kom dr. Berg till nr. 5. Sedan gick han.', 'sv')).toEqual(['Kl. 10 kom dr. Berg till nr. 5.', 'Sedan gick han.']);
    expect(split('Klo. 10 tuli prof. Virtanen. Sitten satoi.', 'fi')).toEqual(['Klo. 10 tuli prof. Virtanen.', 'Sitten satoi.']);
  });

  it('take a closing » in with the sentence', () => {
    expect(split('«Vieni qui.» La porta si aprì.', 'it')).toEqual(['«Vieni qui.»', 'La porta si aprì.']);
  });

  it('still end a sentence before a capital, and at the end of a word that only looks short', () => {
    expect(split('Hij kwam binnen. Zij zweeg.', 'nl')).toEqual(['Hij kwam binnen.', 'Zij zweeg.']);
    expect(split('Dał im. Poszli.', 'pl')).toEqual(['Dał im.', 'Poszli.']);
    expect(split('Het vriest. De rest slaapt.', 'nl')).toEqual(['Het vriest.', 'De rest slaapt.']);
  });

  it('cut a long sentence at its last comma, not a later space', () => {
    const start = `${'Huset var tyst och regnet rann '.repeat(5).trim()},`;
    const text = `${start} ${'och klockan tickade '.repeat(6).trim()}.`;
    expect(split(text, 'sv')[0]).toBe(start);
  });

  it('go by the language’s other codes too', () => {
    expect(split('Den 3. mai 1898 regnet det.', 'nb')).toHaveLength(1);
    expect(split('Den 3. mai 1898 regna det.', 'nn')).toHaveLength(1);
    expect(split('Dhr. Jansen kwam. Hij zat.', 'nl-BE')).toEqual(['Dhr. Jansen kwam.', 'Hij zat.']);
  });
});

describe('the first five languages', () => {
  it('are cut no sooner for a Japanese or Korean word quoted in them', () => {
    const text = `The sign over the door said 雨 and 비 ${'and the wind blew '.repeat(7).trim()}.`;
    expect(text.length).toBeGreaterThan(150);
    expect(split(text, 'en')).toEqual([text]);
  });

  it('keep the rules they had', () => {
    for (const lang of [undefined, 'en', 'fr', 'de', 'es', 'pt', 'pt-BR']) {
      expect(split('Am 3. Mai kam er. „Komm!“ rief sie.', lang)).toEqual(['Am 3.', 'Mai kam er.', '„Komm!“ rief sie.']);
      expect(split('“Come!” she said. Mr. Smith came.', lang)).toEqual(['“Come!”', 'she said.', 'Mr. Smith came.']);
    }
  });
});
