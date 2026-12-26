import { piecesOf, type Case, type Join, type Spoken } from './speak.ts';

/*
 * The graders, strictest first: where the text is cut, checked exactly; gaps and loudness measured
 * by code; then the words a speech-to-text model heard, checked against what each case must and
 * must never say.
 */

export interface Targets {
  gaps: Record<Exclude<Join, 'voice'>, [number, number]>;
  loudness: { target: number; tolerance: number };
}

export interface Graded {
  pass: boolean;
  /** Why it failed, one line each. */
  fails: string[];
  gaps: Array<{ kind: Join; s: number }>;
  /** Each voice's speech level, in dB. */
  levels: Record<string, number>;
  wer: number | null;
  /** The same by letter, for a case that asks for it. */
  cer: number | null;
}

/** Below this a sample counts as quiet: the same line frame.ts draws. */
const QUIET = 0.01;

/** Seconds of quiet a reader hears where two pieces meet, at sample `at`. */
export function gapAt(audio: Float32Array, at: number, rate: number): number {
  let before = 0;
  while (at - before - 1 >= 0 && Math.abs(audio[at - before - 1]) < QUIET) before++;
  let after = 0;
  while (at + after < audio.length && Math.abs(audio[at + after]) < QUIET) after++;
  return (before + after) / rate;
}

/** Speech level in dB: RMS over the 20 ms windows louder than -45 dB, so quiet between words doesn't count. */
export function speechDb(audio: Float32Array, rate: number): number {
  const width = Math.round(rate / 50);
  let sum = 0;
  let count = 0;
  for (let i = 0; i + width <= audio.length; i += width) {
    let window = 0;
    for (let j = i; j < i + width; j++) window += audio[j] * audio[j];
    const rms = Math.sqrt(window / width);
    if (20 * Math.log10(rms + 1e-9) > -45) {
      sum += window;
      count += width;
    }
  }
  if (count === 0) return -Infinity;
  return 20 * Math.log10(Math.sqrt(sum / count));
}

/** Each voice's speech level over every piece it says. */
export function levelsOf(spoken: Spoken): Record<string, number> {
  const byVoice = new Map<string, Float32Array[]>();
  for (const clip of spoken.clips) {
    const list = byVoice.get(clip.voice) ?? [];
    list.push(spoken.audio.subarray(clip.from, clip.to));
    byVoice.set(clip.voice, list);
  }
  const out: Record<string, number> = {};
  for (const [voice, parts] of byVoice) {
    const length = parts.reduce((n, p) => n + p.length, 0);
    const all = new Float32Array(length);
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    out[voice] = speechDb(all, spoken.rate);
  }
  return out;
}

/**
 * Words as plain as they can be compared: lower case, one apostrophe and only inside a word, % as "percent", full stops
 * and thousands' commas gone (p.m. is pm, 3,000 is 3000), a decimal's or a time's mark and any
 * other a space (3,50 is 3 50). Vowel marks stay on their letters (Hindi).
 */
export function normalise(text: string): string {
  let out = text.normalize('NFKC').toLowerCase();
  out = out.replace(/[‘’ʼ]/g, "'");
  out = out.replace(/(^|[^\p{L}\p{N}\p{M}])'+/gu, '$1').replace(/'+(?=$|[^\p{L}\p{N}])/gu, '');
  out = out.replace(/%/g, ' percent');
  out = out.replace(/(\d)[.,](?=\d{1,2}(?!\d))/g, '$1 ');
  out = out.replace(/(\d),(\d)/g, '$1$2');
  out = out.replace(/\./g, '');
  out = out.replace(/[^\p{L}\p{N}\p{M}'/ ]+/gu, ' ');
  out = out.replace(/\s+/g, ' ');
  return out.trim();
}

/** Letters of Japanese and Korean: no spaces between words, or endings joined on to them. */
const JOINED_ON = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Whether `phrase` is heard in `text` as whole words (in Japanese and Korean, letter by letter). Both normalised. */
export function heard(text: string, phrase: string): boolean {
  if (JOINED_ON.test(phrase)) return letters(text).includes(letters(phrase));
  return ` ${normalise(text)} `.includes(` ${normalise(phrase)} `);
}

/**
 * Letters as plain as they can be compared: no spaces, and ways of writing the same sound made one.
 * Arabic's vowel marks and the hamza on an alef, and Hindi's dots, are often left out in writing.
 */
export function letters(text: string): string {
  let out = normalise(text).normalize('NFD');
  out = out.replace(/[\u064B-\u0655\u0670\u0640]/g, '').replace(/\u0671/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
  out = out.replace(/\u093C/g, '').replace(/\u0901/g, '\u0902');
  return out.normalize('NFC').replace(/[' ]/g, '');
}

/** Ways of writing the same Japanese sound in our letters, each made the one Whisper's words are compared in. */
const SAME_SOUNDS: Array<[RegExp, string]> = [
  [/[tc]ch/g, 'ch'],
  [/m(?=[bmp])/g, 'n'],
  [/([aiu])\1+/g, '$1'],
  [/e[ei]/g, 'e'],
  [/o[ou]/g, 'o'],
  [/oh(?![aiueoy])/g, 'o'],
  [/([kstp])\1/g, '$1'],
  [/l/g, 'r'],
];

/** Japanese names as they're compared: Ryuuen and Ryūen are the same, and so are Sempai and Senpai. */
export function soundsOf(names: string): string {
  let out = letters(names.normalize('NFD').replace(/\u0304/g, ''));
  for (const [ways, one] of SAME_SOUNDS) out = out.replace(ways, one);
  return out;
}

/** The letter error rate of Japanese names, however either is spelled. */
export const nameErr = (wanted: string, said: string) => errorRate([...soundsOf(wanted)], [...soundsOf(said)]);

/** Word error rate: the fewest words changed, added or dropped to turn `said` into `wanted`, over `wanted`'s words. */
export function wer(wanted: string, said: string): number {
  return errorRate(normalise(wanted).split(' ').filter(Boolean), normalise(said).split(' ').filter(Boolean));
}

/** The same by letter. */
export function cer(wanted: string, said: string): number {
  return errorRate([...letters(wanted)], [...letters(said)]);
}

function errorRate(a: string[], b: string[]): number {
  if (a.length === 0) return b.length === 0 ? 0 : 1;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const change = row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      next.push(Math.min(change, row[j] + 1, next[j - 1] + 1));
    }
    row = next;
  }
  return row[b.length] / a.length;
}

/** What's wrong with where a case's paragraphs are cut, for one that says. */
export function cutFails(c: Case): string[] {
  if (!c.pieces) return [];
  const cut = piecesOf(c).map((p) => p.text.trim());
  if (cut.join('|') === c.pieces.join('|')) return [];
  return [`cut as "${cut.join('" "')}"`];
}

/** The words a case wants heard: its paragraphs, once for each voice that says them. */
export function wantedText(c: Case): string {
  const once = c.paras.join(' ');
  const times = c.voices?.length ?? 1;
  return Array.from({ length: times }, () => once).join(' ');
}

/** Only the word checks, for a transcript. */
export function wordFails(c: Case, transcript: string): { fails: string[]; wer: number | null; cer: number | null } {
  const fails: string[] = [];
  for (const options of c.say ?? []) {
    const found = options.some((o) => heard(transcript, o));
    if (!found) fails.push(`never heard "${options[0]}"`);
  }
  for (const bad of c.never ?? []) {
    if (heard(transcript, bad)) fails.push(`heard "${bad}"`);
  }
  let rate: number | null = null;
  if (c.maxWer !== undefined) {
    rate = wer(wantedText(c), transcript);
    if (rate > c.maxWer) fails.push(`word error rate ${rate.toFixed(2)} over ${c.maxWer}`);
  }
  let byLetter: number | null = null;
  if (c.maxCer !== undefined) {
    byLetter = c.names ? nameErr(wantedText(c), transcript) : cer(wantedText(c), transcript);
    if (byLetter > c.maxCer) fails.push(`letter error rate ${byLetter.toFixed(2)} over ${c.maxCer}`);
  }
  return { fails, wer: rate, cer: byLetter };
}

/** Every check a case asks for, on one run of it. */
export function grade(c: Case, spoken: Spoken, transcript: string, targets: Targets): Graded {
  const fails = cutFails(c);
  const gaps = spoken.joins.map((j) => ({ kind: j.kind, s: gapAt(spoken.audio, j.at, spoken.rate) }));
  if (c.checks?.includes('gaps')) {
    for (const g of gaps) {
      if (g.kind === 'voice') continue;
      const [low, high] = targets.gaps[g.kind];
      if (g.s < low || g.s > high) fails.push(`${g.kind} gap ${g.s.toFixed(2)} s, wanted ${low} to ${high}`);
    }
  }
  const levels = levelsOf(spoken);
  if (c.checks?.includes('loudness')) {
    const { target, tolerance } = targets.loudness;
    for (const [voice, db] of Object.entries(levels)) {
      if (Math.abs(db - target) > tolerance) fails.push(`${voice} at ${db.toFixed(1)} dB, wanted ${target} ± ${tolerance}`);
    }
  }
  const words = wordFails(c, transcript);
  fails.push(...words.fails);
  return { pass: fails.length === 0, fails, gaps, levels, wer: words.wer, cer: words.cer };
}
