import { readFile } from 'node:fs/promises';
import { readingsWithin, saidAs, type Reading } from '../../frontend/src/books/furigana.ts';
import type { Sentence } from '../../frontend/src/features/reader/narration.ts';
import { sentencesIn } from '../../frontend/src/features/reader/sentences.ts';
import { framed } from '../../frontend/src/features/reader/voice/frame.ts';
import { inTwo, type Marks } from '../../frontend/src/features/reader/voice/two.ts';
import { makeFiles } from '../../server/src/speech/files.ts';
import { Phonon, PHONON_RATE } from '../../shared/src/speech.ts';
import { langOf, readersIn, type Lang } from '../../shared/src/voices.ts';

/*
 * Says a case the way the reader does: the app's own sentence splitter, its cut into voices for
 * spoken lines, Phonon as shared/src/speech.ts runs it, and each clip framed as the player plays it.
 * What comes back is the sound a reader hears, end to end, and where each piece meets the next.
 */

export interface Line {
  para: number;
  /** The spoken line's exact text in its paragraph, quote marks and all. */
  quote: string;
  voice: string;
}

export interface Case {
  id: string;
  /** The language it's in; English when it doesn't say. */
  lang?: Lang;
  paras: string[];
  voice?: string;
  lines?: Line[];
  voices?: string[];
  checks?: Array<'gaps' | 'loudness'>;
  say?: string[][];
  never?: string[];
  maxWer?: number;
  /** Letters changed, added or dropped, for a language whose words Whisper spaces or spells its own way. */
  maxCer?: number;
  /** Its paragraphs are Japanese names: each is heard alone, as Japanese, and `maxCer` is over them all. */
  names?: boolean;
  /** The pieces its paragraphs must be cut into, exactly. */
  pieces?: string[];
  wrong?: string;
  /** Words with a reading over them in the book, and the reading (furigana). */
  readings?: Record<string, string>;
}

/** Where two pieces meet: inside a sentence, between sentences, paragraphs, past a scene break, or two voices' turns. */
export type Join = 'cut' | 'sentence' | 'paragraph' | 'scene' | 'voice';

export interface Piece {
  text: string;
  /** The text as the voice is given it, each word with a reading over it as its reading. */
  said: string;
  voice: string;
  block: number;
  /** Which voice's turn, for a case said by each of `voices` in turn. */
  turn: number;
}

export interface Spoken {
  /** What the reader hears, every piece played in order. */
  audio: Float32Array;
  rate: number;
  /** Where each piece after the first starts, in samples, and how it meets the one before. */
  joins: Array<{ at: number; kind: Join }>;
  /** Each piece's samples, by its voice and turn. */
  clips: Array<{ voice: string; turn: number; from: number; to: number }>;
  /** Time Phonon took, in ms. */
  synthMs: number;
}

/** The language a case is in. */
export const langOfCase = (c: Case): Lang => c.lang ?? 'en';

/** The voice that says a case: its own, or its language's first. */
export const voiceOf = (c: Case): string => c.voice ?? readersIn(langOfCase(c))[0].key;

/** Ends a sentence, as the splitter cuts them: a full stop, ! ? or …, then any closing quotes or brackets. */
const ENDS = /[.!?…؟。！？।]+["”’)\]»」』]*\s*$/;

/** A case's paragraphs as the reader's sentences. */
function sentencesOf(paras: string[], lang: Lang): Sentence[] {
  const out: Sentence[] = [];
  for (const [block, text] of paras.entries()) {
    for (const [start, end] of sentencesIn(text, 0, lang)) {
      out.push({ section: 0, block, start, end, text: text.slice(start, end) });
    }
  }
  return out;
}

/** The marks the AI would give the case's spoken lines: each line is its own speaker. */
function marksOf(c: Case): Marks {
  const lines = c.lines ?? [];
  return {
    made: '',
    prints: [],
    narratorAt: () => null,
    linesIn: (_section, block) => {
      const out: Array<[number, number, 'F', number]> = [];
      for (const [who, line] of lines.entries()) {
        if (line.para !== block) continue;
        const start = c.paras[block].indexOf(line.quote);
        if (start < 0) throw new Error(`${c.id}: no "${line.quote}" in paragraph ${block}`);
        out.push([start, start + line.quote.length, 'F', who]);
      }
      out.sort((a, b) => a[0] - b[0]);
      return out;
    },
    tellerAt: () => -1,
    picks: new Map(),
    ids: new Map(),
  };
}

/** Where a paragraph's words with a reading over them stand. */
function readingsOver(c: Case, para: string): Reading[] {
  const out: Reading[] = [];
  for (const [word, say] of Object.entries(c.readings ?? {})) {
    for (let at = para.indexOf(word); at >= 0; at = para.indexOf(word, at + word.length)) {
      out.push({ start: at, end: at + word.length, say });
    }
  }
  return out;
}

/** What the reader says for a case, piece by piece, each in its voice. */
export function piecesOf(c: Case): Piece[] {
  const voice = voiceOf(c);
  let list = sentencesOf(c.paras, langOfCase(c));
  if (c.lines) {
    list = inTwo(list, marksOf(c), 'F', () => true, true);
  }
  const once = list.map((s) => {
    let pieceVoice = voice;
    if (c.lines && s.who !== undefined && s.who >= 0) {
      pieceVoice = c.lines[s.who].voice;
    }
    const own = readingsWithin(readingsOver(c, c.paras[s.block]), s.start, s.end);
    return { text: s.text, said: saidAs(s.text, own), voice: pieceVoice, block: s.block, turn: 0 };
  });
  if (!c.voices) return once;
  const out: Piece[] = [];
  for (const [turn, v] of c.voices.entries()) {
    for (const p of once) out.push({ ...p, voice: v, turn });
  }
  return out;
}

/** How piece `b` meets piece `a` before it. */
export function joinOf(a: Piece, b: Piece): Join {
  if (a.turn !== b.turn) return 'voice';
  if (a.block === b.block) {
    if (ENDS.test(a.text)) return 'sentence';
    return 'cut';
  }
  if (b.block - a.block > 1) return 'scene';
  return 'paragraph';
}

/** The samples of a 16-bit mono WAV, as frame.ts writes them. */
async function samplesOf(blob: Blob): Promise<Float32Array> {
  const bytes = new DataView(await blob.arrayBuffer());
  const n = (bytes.byteLength - 44) / 2;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = bytes.getInt16(44 + i * 2, true) / 0x7fff;
  }
  return out;
}

/** One language's Phonon model, with each of these voices of it loaded. Files come from where the server gets them. */
export async function loadVoices(keys: string[], dir: string): Promise<Phonon> {
  const files = makeFiles(dir);
  const first = await files.ensure(keys[0]);
  const [wasm, model, tokenizer, config] = await Promise.all(
    [first.wasm, first.model, first.tokenizer, first.config].map((p) => readFile(p)),
  );
  const phonon = await Phonon.load({ wasm, model, tokenizer, config }, first.lang);
  for (const key of keys) {
    if (langOf(key) !== first.lang) throw new Error(`${key} isn’t one of the voices in ${first.lang}`);
    const f = await files.ensure(key);
    phonon.addVoice(key, await readFile(f.voice));
  }
  return phonon;
}

/**
 * The sound of each turn, for a case said by each of its voices in turn: Whisper drops a line it
 * hears again, so each turn is heard on its own. A turn longer than `most` seconds is parted between
 * two clips: Whisper writes only so much for each 30 seconds, too little for Hindi's letters.
 */
export function turnsOf(spoken: Spoken, most = Infinity): Float32Array[] {
  const out: Float32Array[] = [];
  let turn = spoken.clips[0]?.turn ?? 0;
  let from = 0;
  for (const clip of spoken.clips) {
    const tooLong = clip.to - from > most * spoken.rate;
    if (clip.from > from && (clip.turn !== turn || tooLong)) {
      out.push(spoken.audio.subarray(from, clip.from));
      from = clip.from;
    }
    turn = clip.turn;
  }
  out.push(spoken.audio.subarray(from));
  return out;
}

/** Says the pieces and plays them one after another, as the reader would at 1x. */
export async function speak(phonon: Phonon, pieces: Piece[]): Promise<Spoken> {
  const played: Float32Array[] = [];
  const joins: Spoken['joins'] = [];
  const clips: Spoken['clips'] = [];
  let length = 0;
  let synthMs = 0;
  for (const [i, piece] of pieces.entries()) {
    const started = performance.now();
    const audio = await phonon.say(piece.voice, piece.said);
    synthMs += performance.now() - started;
    const { blob } = framed({ audio, rate: PHONON_RATE }, 1);
    const samples = await samplesOf(blob);
    if (i > 0) joins.push({ at: length, kind: joinOf(pieces[i - 1], piece) });
    clips.push({ voice: piece.voice, turn: piece.turn, from: length, to: length + samples.length });
    played.push(samples);
    length += samples.length;
  }
  const audio = new Float32Array(length);
  let at = 0;
  for (const p of played) {
    audio.set(p, at);
    at += p.length;
  }
  return { audio, rate: PHONON_RATE, joins, clips, synthMs };
}
