import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { langOf, LANGS, readersIn } from '../../shared/src/voices.ts';
import { cer, cutFails, gapAt, grade, heard, letters, nameErr, normalise, soundsOf, speechDb, wantedText, wer, wordFails, type Targets } from './grade.ts';
import { joinOf, langOfCase, piecesOf, turnsOf, voiceOf, type Case, type Piece, type Spoken } from './speak.ts';
import { flipped, scoreOver } from './run.ts';

const RATE = 1000;
const targets: Targets = {
  gaps: { cut: [0.08, 0.25], sentence: [0.25, 0.45], paragraph: [0.6, 0.9], scene: [1, 1.6] },
  loudness: { target: -20, tolerance: 1 },
};

/** `ms` of a steady tone at `level` (0 to 1), then `quiet` ms of nothing. */
function tone(ms: number, level: number, quiet = 0): Float32Array {
  const out = new Float32Array(ms + quiet);
  for (let i = 0; i < ms; i++) out[i] = i % 2 === 0 ? level : -level;
  return out;
}

function joined(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

describe('normalise', () => {
  it('drops full stops, keeps words', () => {
    expect(normalise('It was 10:30 p.m. on July 4th, 1776.')).toBe('it was 10 30 pm on july 4th 1776');
  });
  it('joins thousands and says percent', () => {
    expect(normalise('Over 3,000 men, 50% of them')).toBe('over 3000 men 50 percent of them');
  });
  it('makes curly apostrophes plain and dashes spaces', () => {
    expect(normalise('I thought—no, I knew’t')).toBe("i thought no i knew't");
  });
});

describe('normalise in other languages', () => {
  it('keeps a Hindi word’s vowel marks', () => {
    expect(normalise('दिन में, रात।')).toBe('दिन में रात');
  });
  it('writes thousands and decimals one way', () => {
    expect(normalise('1.250 o 1,250')).toBe('1250 o 1250');
    expect(normalise('3,50 e 10.30')).toBe('3 50 e 10 30');
  });
});

describe('letters and cer', () => {
  it('drop the spaces, which Whisper puts its own way', () => {
    expect(cer('집은 조용했다.', '집은조용했다')).toBe(0);
  });
  it('take Arabic with or without its vowel marks and hamzas', () => {
    expect(letters('كَانَ أحمد')).toBe(letters('كان احمد'));
  });
  it('take Hindi with or without its dots', () => {
    expect(letters('मेज़ सँकरे')).toBe(letters('मेज संकरे'));
  });
  it('count a changed letter, vowel marks of Hindi included', () => {
    expect(cer('雨が窓を', '雨が窓に')).toBe(0.25);
    expect(cer('दिन', 'दान')).toBeGreaterThan(0);
  });
});

describe('soundsOf and nameErr', () => {
  it('take a name however its sounds are written', () => {
    for (const way of ['Ryuuen', 'Ryūen', 'ryu en', 'Ryu\u0304en.']) expect(soundsOf(way)).toBe('ryuen');
    expect(soundsOf('Satou, Satoo, Satoh, Satō')).toBe('satosatosatosato');
    expect(soundsOf('Senpai')).toBe(soundsOf('sempai'));
    expect(soundsOf('Isshiki Matcha')).toBe(soundsOf('ishiki macha'));
    expect(soundsOf('Reiko')).toBe(soundsOf('Reeko'));
  });
  it('keep sounds that aren’t the same apart', () => {
    expect(soundsOf('Inoue')).toBe('inoe');
    expect(soundsOf('Kaori')).not.toBe(soundsOf('Kori'));
    expect(soundsOf('Ohana')).toBe('ohana');
    expect(nameErr('Kaede', 'keidi')).toBeCloseTo(2 / 5);
    expect(nameErr('Yamada-san', 'yamada dasshu san')).toBeGreaterThan(0.4);
  });
  it('are how a case of names is graded', () => {
    const c: Case = { id: 'x', paras: ['Satou.', 'Ryuuen.'], names: true, maxCer: 0.1 };
    expect(wordFails(c, 'satō ryūen').fails).toEqual([]);
    expect(wordFails({ ...c, names: false }, 'satō ryūen').fails).toHaveLength(1);
    expect(wordFails(c, 'sado ryan').fails).toHaveLength(1);
  });
});

describe('cutFails', () => {
  const c: Case = { id: 't', lang: 'ja', paras: ['雨だ。朝だ。'] };
  it('passes only the exact cut', () => {
    expect(cutFails({ ...c, pieces: ['雨だ。', '朝だ。'] })).toEqual([]);
    expect(cutFails({ ...c, pieces: ['雨だ。朝だ。'] })).toEqual(['cut as "雨だ。" "朝だ。"']);
    expect(cutFails(c)).toEqual([]);
  });
});

describe('a case’s language', () => {
  it('is English unless it says, and picks the voice', () => {
    expect(voiceOf({ id: 't', paras: [] })).toBe('phonon:everly');
    const its = voiceOf({ id: 't', lang: 'ko', paras: [] });
    expect(readersIn('ko').map((v) => v.key)).toContain(its);
  });
  it('calls a Japanese, a Hindi and an Arabic end of a sentence one', () => {
    for (const [lang, text] of [['ja', '雨だ。「朝だ。」彼は立った。'], ['hi', 'शाम थी। वह रुकी।'], ['ar', 'من هناك؟ لا أحد.']] as const) {
      const pieces = piecesOf({ id: 't', lang, paras: [text] });
      expect(pieces.length).toBeGreaterThan(1);
      expect(joinOf(pieces[0], pieces[1]), lang).toBe('sentence');
    }
  });
});

describe('the cases of every language but English', () => {
  const read = (name: string) => (JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8')) as { cases: Case[] }).cases;
  const cases = read('./cases-langs.json');
  const others = LANGS.slice(1);

  it('cover each language, in every one of its voices', () => {
    for (const lang of others) {
      const its = cases.filter((c) => langOfCase(c) === lang);
      expect(its.length, lang).toBeGreaterThanOrEqual(6);
      const said = new Set(its.flatMap((c) => c.voices ?? []));
      expect([...said].sort(), lang).toEqual(readersIn(lang).map((v) => v.key).sort());
    }
  });
  it('are each said by voices of their language, with no id twice', () => {
    for (const c of cases) {
      for (const p of piecesOf(c)) expect(langOf(p.voice), c.id).toBe(langOfCase(c));
    }
    const ids = [...read('./cases.json'), ...cases].map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('are cut exactly as they say', () => {
    for (const c of cases) expect(cutFails(c), c.id).toEqual([]);
  });
});

describe('heard', () => {
  it('finds whole words only', () => {
    expect(heard('The U.S. sent help', 'us')).toBe(true);
    expect(heard('Henry VIII ruled', 'henry viii')).toBe(true);
    expect(heard('St. James Saints', 'saint')).toBe(false);
  });
  it('finds Japanese and Korean words with others joined on', () => {
    expect(heard('手紙の日付は1898年5月3日だった', '1898年5月3日')).toBe(true);
    expect(heard('기차는 10시 30분에 떠났고', '10시 30분')).toBe(true);
    expect(heard('ごはいは猫である', '吾輩は')).toBe(false);
  });
});

describe('wer', () => {
  it('is 0 for the same words, however written', () => {
    expect(wer('He ran. She hid.', 'he ran, she hid')).toBe(0);
  });
  it('is 0 whatever the quotes, and keeps an apostrophe inside a word', () => {
    expect(wer('‘Waar was je?’ vroeg hij.', 'Waar was je? vroeg hij.')).toBe(0);
    expect(normalise('‘she’s here’')).toBe("she's here");
  });
  it('counts a changed, a dropped and an added word', () => {
    expect(wer('the cold wind blew', 'the old wind blew')).toBe(0.25);
    expect(wer('the cold wind blew', 'the cold wind')).toBe(0.25);
    expect(wer('the cold wind blew', 'the cold wind blew hard')).toBe(0.25);
  });
  it('is 1 when nothing was heard', () => {
    expect(wer('the cold wind', '')).toBe(1);
  });
});

describe('gapAt', () => {
  it('counts the quiet on both sides of a join', () => {
    const audio = joined(tone(100, 0.5, 300), new Float32Array(200), tone(100, 0.5));
    expect(gapAt(audio, 400, RATE)).toBe(0.5);
  });
  it('is 0 when sound runs straight on', () => {
    const audio = joined(tone(100, 0.5), tone(100, 0.5));
    expect(gapAt(audio, 100, RATE)).toBe(0);
  });
});

describe('speechDb', () => {
  it('measures a steady tone, ignoring quiet around it', () => {
    expect(speechDb(tone(1000, 0.1, 3000), RATE)).toBeCloseTo(-20, 1);
  });
  it('is minus infinity for silence', () => {
    expect(speechDb(new Float32Array(1000), RATE)).toBe(-Infinity);
  });
});

describe('piecesOf and joinOf', () => {
  it('cuts sentences and paragraphs as the reader does', () => {
    const c: Case = { id: 't', paras: ['He ran. She hid.', 'Then quiet.'] };
    const pieces = piecesOf(c);
    expect(pieces.map((p) => p.text.trim())).toEqual(['He ran.', 'She hid.', 'Then quiet.']);
    expect(joinOf(pieces[0], pieces[1])).toBe('sentence');
    expect(joinOf(pieces[1], pieces[2])).toBe('paragraph');
  });
  it('gives spoken lines their own voice and cuts inside the sentence', () => {
    const c: Case = {
      id: 't',
      paras: ['“Come here,” she said.'],
      voice: 'phonon:hugh',
      lines: [{ para: 0, quote: '“Come here,”', voice: 'phonon:everly' }],
    };
    const pieces = piecesOf(c);
    expect(pieces.map((p) => p.voice)).toEqual(['phonon:everly', 'phonon:hugh']);
    expect(joinOf(pieces[0], pieces[1])).toBe('cut');
  });
  it('calls a paragraph with nothing to say a scene break', () => {
    const pieces = piecesOf({ id: 't', paras: ['The end.', '* * *', 'Morning.'] });
    expect(joinOf(pieces[0], pieces[1])).toBe('scene');
  });
  it('says the text once in each voice, each its own turn', () => {
    const pieces = piecesOf({ id: 't', paras: ['Hi there.'], voices: ['a', 'b'] });
    expect(pieces.map((p) => `${p.voice}${p.turn}`)).toEqual(['a0', 'b1']);
    expect(joinOf(pieces[0], pieces[1])).toBe('voice');
  });
});

describe('turnsOf', () => {
  it('slices the sound at each new turn', () => {
    const spoken: Spoken = {
      audio: new Float32Array(30),
      rate: RATE,
      joins: [],
      clips: [
        { voice: 'a', turn: 0, from: 0, to: 10 },
        { voice: 'a', turn: 0, from: 10, to: 15 },
        { voice: 'b', turn: 1, from: 15, to: 30 },
      ],
      synthMs: 0,
    };
    expect(turnsOf(spoken).map((t) => t.length)).toEqual([15, 15]);
  });
  it('parts a long turn between two clips, and never inside one', () => {
    const clip = (from: number, to: number) => ({ voice: 'a', turn: 0, from, to });
    const spoken: Spoken = { audio: new Float32Array(9000), rate: RATE, joins: [], clips: [clip(0, 3000), clip(3000, 5000), clip(5000, 9000)], synthMs: 0 };
    expect(turnsOf(spoken, 5).map((t) => t.length)).toEqual([5000, 4000]);
    expect(turnsOf(spoken, 1).map((t) => t.length)).toEqual([3000, 2000, 4000]);
    expect(turnsOf(spoken).map((t) => t.length)).toEqual([9000]);
  });
});

describe('wordFails', () => {
  const c: Case = { id: 't', paras: ['x'], say: [['henry the eighth', 'henry viii']], never: ['i i i'] };
  it('passes any one of the right ways', () => {
    expect(wordFails(c, 'Henry VIII ruled.').fails).toEqual([]);
  });
  it('fails a wrong way, and says why', () => {
    expect(wordFails(c, 'Henry the I, I, I ruled.').fails).toEqual(['never heard "henry the eighth"', 'heard "i i i"']);
  });
  it('fails too many letters wrong, where a language is told by its letters', () => {
    const ja: Case = { id: 't', lang: 'ja', paras: ['雨が窓を流れていた。'], maxCer: 0.12 };
    expect(wordFails(ja, '雨が窓を流れていた').fails).toEqual([]);
    expect(wordFails(ja, '雨が町を流れた').fails).toEqual(['letter error rate 0.33 over 0.12']);
  });
  it('has a word with a reading over it said as its reading, and the text left alone', () => {
    const [first, second] = piecesOf({ id: 't', lang: 'ja', paras: ['雨だ。弱虫の弱虫。'], readings: { 弱虫: 'よわむし' } });
    expect(first).toMatchObject({ text: '雨だ。', said: '雨だ。' });
    expect(second).toMatchObject({ text: '弱虫の弱虫。', said: 'よわむしのよわむし。' });
  });
  it('wants the text once for each voice', () => {
    expect(wantedText({ id: 't', paras: ['a b.', 'c.'], voices: ['x', 'y'] })).toBe('a b. c. a b. c.');
  });
});

describe('grade', () => {
  const piece = (block: number): Piece => ({ text: 'Hi.', said: 'Hi.', voice: 'v', block, turn: 0 });
  const audio = joined(tone(100, 0.1, 350), tone(100, 0.1));
  const spoken: Spoken = {
    audio,
    rate: RATE,
    joins: [{ at: 450, kind: joinOf(piece(0), piece(0)) }],
    clips: [{ voice: 'v', turn: 0, from: 0, to: 550 }],
    synthMs: 1,
  };
  it('passes a sentence gap and a level inside the targets', () => {
    const g = grade({ id: 't', paras: ['Hi. Hi.'], checks: ['gaps', 'loudness'] }, spoken, 'Hi. Hi.', targets);
    expect(g.fails).toEqual([]);
    expect(g.pass).toBe(true);
  });
  it('fails the same gap where a paragraph wants a longer one', () => {
    const para = { ...spoken, joins: [{ at: 450, kind: joinOf(piece(0), piece(1)) }] };
    const g = grade({ id: 't', paras: ['Hi.', 'Hi.'], checks: ['gaps'] }, para, 'Hi. Hi.', targets);
    expect(g.fails).toEqual(['paragraph gap 0.35 s, wanted 0.6 to 0.9']);
  });
  it('fails a sentence gap that is too long', () => {
    const long = { ...spoken, audio: joined(tone(100, 0.1, 700), tone(100, 0.1)), joins: [{ at: 800, kind: joinOf(piece(0), piece(0)) }] };
    const g = grade({ id: 't', paras: ['Hi. Hi.'], checks: ['gaps'] }, long, 'Hi. Hi.', targets);
    expect(g.fails).toEqual(['sentence gap 0.70 s, wanted 0.25 to 0.45']);
  });
  it('fails a voice too quiet', () => {
    const quiet = { ...spoken, audio: joined(tone(100, 0.05, 350), tone(100, 0.05)) };
    const g = grade({ id: 't', paras: ['Hi.'], checks: ['loudness'] }, quiet, 'Hi.', targets);
    expect(g.pass).toBe(false);
  });
  it('fails sentences cut in the wrong place', () => {
    const g = grade({ id: 't', lang: 'ja', paras: ['雨だ。朝だ。'], pieces: ['雨だ。朝だ。'] }, spoken, '雨だ朝だ', targets);
    expect(g.fails).toEqual(['cut as "雨だ。" "朝だ。"']);
  });
  it('checks nothing a case did not ask for', () => {
    const g = grade({ id: 't', paras: ['Hi.'] }, { ...spoken, audio: joined(tone(100, 0.05, 900), tone(100, 0.05)) }, '', targets);
    expect(g.pass).toBe(true);
  });
});

describe('flipped', () => {
  const results = (rates: Record<string, number>) => ({
    when: '',
    commit: '',
    score: 0,
    graderCaught: '',
    cases: Object.entries(rates).map(([id, passRate]) => ({ id, passRate, runs: [] })),
  });
  it('lists only cases that passed every run before and not now', () => {
    expect(flipped(results({ a: 1, b: 1, c: 0.67 }), results({ a: 1, b: 0.67, c: 0 }))).toEqual(['b']);
  });
});

describe('scoreOver', () => {
  const result = (id: string, passRate: number) => ({ id, passRate, runs: [] });
  it('counts only the cases both runs have', () => {
    const before = [result('a', 1), result('b', 0)];
    const now = [result('a', 1), result('b', 0), result('new', 0)];
    expect(scoreOver(now, before)).toBe(50);
    expect(scoreOver(before, now)).toBe(50);
    expect(scoreOver([], before)).toBe(0);
  });
});
