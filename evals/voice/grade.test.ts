import { describe, expect, it } from 'vitest';
import { gapAt, grade, heard, normalise, speechDb, wantedText, wer, wordFails, type Targets } from './grade.ts';
import { joinOf, piecesOf, turnsOf, type Case, type Piece, type Spoken } from './speak.ts';
import { flipped } from './run.ts';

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

describe('heard', () => {
  it('finds whole words only', () => {
    expect(heard('The U.S. sent help', 'us')).toBe(true);
    expect(heard('Henry VIII ruled', 'henry viii')).toBe(true);
    expect(heard('St. James Saints', 'saint')).toBe(false);
  });
});

describe('wer', () => {
  it('is 0 for the same words, however written', () => {
    expect(wer('He ran. She hid.', 'he ran, she hid')).toBe(0);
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
});

describe('wordFails', () => {
  const c: Case = { id: 't', paras: ['x'], say: [['henry the eighth', 'henry viii']], never: ['i i i'] };
  it('passes any one of the right ways', () => {
    expect(wordFails(c, 'Henry VIII ruled.').fails).toEqual([]);
  });
  it('fails a wrong way, and says why', () => {
    expect(wordFails(c, 'Henry the I, I, I ruled.').fails).toEqual(['never heard "henry the eighth"', 'heard "i i i"']);
  });
  it('wants the text once for each voice', () => {
    expect(wantedText({ id: 't', paras: ['a b.', 'c.'], voices: ['x', 'y'] })).toBe('a b. c. a b. c.');
  });
});

describe('grade', () => {
  const piece = (block: number): Piece => ({ text: 'Hi.', voice: 'v', block, turn: 0 });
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
