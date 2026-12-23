import { LANGS } from '@breader/shared/voices';
import { spokenIn } from '@breader/shared/spoken-newer';
import { describe, expect, it } from 'vitest';

/* What Phonon is given to say in the ten newer languages, where their models read the text wrong. */

describe('spokenIn', () => {
  it('leaves the first five languages as they’re written', () => {
    for (const lang of LANGS.slice(0, 5)) expect(spokenIn(lang, '… , I don’t know…')).toBe('… , I don’t know…');
  });

  it('takes off marks with no sound that a line opens with, which had it said twice', () => {
    expect(spokenIn('no', '… jeg vet ikke.')).toBe('jeg vet ikke.');
    expect(spokenIn('no', ', sa hun. ')).toBe('sa hun. ');
    expect(spokenIn('fi', '... en tiedä.')).toBe('en tiedä.');
    expect(spokenIn('pl', ' — odpowiedziała. ')).toBe('odpowiedziała. ');
    expect(spokenIn('it', '«… non lo so.»')).toBe('«non lo so.»');
  });

  it('keeps a quote’s own mark, a number’s minus and point, and dots further in', () => {
    expect(spokenIn('sv', '”Ute”')).toBe('”Ute”');
    expect(spokenIn('nl', '-5 graden')).toBe('-5 graden');
    expect(spokenIn('ko', '.5초')).toBe('.5초');
    expect(spokenIn('nl', 'Ik weet het… morgen.')).toBe('Ik weet het… morgen.');
  });

  it('pauses at dots and brackets in Japanese, never saying them', () => {
    expect(spokenIn('ja', '知らない……たぶん明日。')).toBe('、知らない、たぶん明日。');
    expect(spokenIn('ja', '「……知らないよ、君。」')).toBe('、知らないよ、君。」');
    expect(spokenIn('ja', '知らない・・・。')).toBe('知らない。');
    expect(spokenIn('ja', '【第一章】')).toBe('第一章、');
    expect(spokenIn('ja', '「行こう！」「うん！」')).toBe('行こう！」「うん！」');
    expect(spokenIn('ja', '彼は笑った（ような気がした）。')).toBe('、彼は笑った、ような気がした。');
    expect(spokenIn('ja', '東京（とうきょう）は大きい。')).toBe('、東京、とうきょうは大きい。');
    expect(spokenIn('ja', '「外よ」と彼女は言った。')).toBe('、外よ」と彼女は言った。');
    expect(spokenIn('ja', 'New York は大きい。')).toBe('、New York は大きい。');
  });

  it('leaves out waves and low lines, read as their names', () => {
    expect(spokenIn('ko', '안녕~')).toBe('안녕 ');
    expect(spokenIn('ja', '待ってくれよ〜')).toBe('、待ってくれよ ');
    expect(spokenIn('nl', '_Niemand kwam._')).toBe('Niemand kwam. ');
  });

  it('gives a Japanese line room before its first sound, but not one of a word or two', () => {
    expect(spokenIn('ja', '今日は朝から雨だ。')).toBe('、今日は朝から雨だ。');
    expect(spokenIn('ja', 'はい。')).toBe('はい。');
    expect(spokenIn('ja', '行こう。')).toBe('行こう。');
  });

  it('spells in kana the Japanese words the voices read wrong', () => {
    expect(spokenIn('ja', '今朝、彼は台所で頷いた。')).toBe('、けさ、彼はだいどころでうなずいた。');
    expect(spokenIn('ja', '急いで家に帰った。急に雨が降った。')).toBe('、いそいで家に帰った。急に雨が降った。');
    expect(spokenIn('ja', '吾輩はそう云った。')).toBe('、わがはいはそういった。');
    expect(spokenIn('ja', '三日後の一月一日は元日だ。')).toBe('、みっかごのいちがつついたちはがんじつだ。');
  });

  it('leaves the words that only look like them', () => {
    expect(spokenIn('ja', '歌の下手人を追って云々と話す。')).toBe('、歌の下手人を追って云々と話す。');
    expect(spokenIn('ja', '空が青い夏の日だった。')).toBe('、空が青い夏の日だった。');
  });
});
