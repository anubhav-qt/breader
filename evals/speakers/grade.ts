import type { Graded } from '../shared/report.ts';

/*
 * Who reads each line of a passage, from the marks, against who should.
 */

/** A line to look at: some of its words, and who must read them. */
export interface Line {
  /** Found once in the passage. */
  words: string;
  /** A cast id, or several where any is right. - for words no one says. */
  who: string | string[];
  /** Someone else's words, inside another's line. */
  inside?: boolean;
  /** A thought, marked as one. */
  think?: boolean;
}

/** A stretch of a paragraph marked for someone (ai/tools/marks.ts, Span). */
export interface Marked {
  start: number;
  end: number;
  who: string;
  think: boolean;
}

export interface Heard {
  who: string;
  think: boolean;
}

/** Read by the narrator: no one was marked for it. */
export const NARRATOR = '-';
/** The share of a passage's lines that must be right. One wrong in ten is let by; one in a short passage isn't. */
export const LEAST_RIGHT = 0.9;

const LETTER = /[\p{L}\p{N}]/u;

/** Who reads most of the letters from `start` to `end`: a mark a word longer or shorter is still theirs. */
export function readerOf(text: string, spans: Marked[], start: number, end: number): Heard {
  const letters = new Map<string, number>();
  let most: Heard = { who: NARRATOR, think: false };
  let best = 0;
  for (let i = start; i < end; i++) {
    if (!LETTER.test(text[i])) continue;
    const span = spans.find((s) => i >= s.start && i < s.end);
    const heard: Heard = { who: span?.who ?? NARRATOR, think: span?.think ?? false };
    const key = `${heard.who} ${heard.think}`;
    const n = (letters.get(key) ?? 0) + 1;
    letters.set(key, n);
    if (n > best) {
      best = n;
      most = heard;
    }
  }
  return most;
}

/** What's wrong with how a line was heard, or null when it's right. */
function wrongIn(line: Line, heard: Heard | undefined): string | null {
  if (!heard) return `“${line.words}” wasn’t looked at`;
  const right = [line.who].flat();
  if (!right.includes(heard.who)) return `“${line.words}” is read by ${heard.who}, not ${right.join(' or ')}`;
  if (line.think && !heard.think) return `“${line.words}” isn’t marked as a thought`;
  if (!line.think && heard.think) return `“${line.words}” is marked as a thought, but it’s said aloud`;
  return null;
}

export function gradeLines(lines: Line[], heard: Heard[]): Graded {
  const fails: string[] = [];
  for (const [i, line] of lines.entries()) {
    const wrong = wrongIn(line, heard[i]);
    if (wrong) fails.push(wrong);
  }
  const share = (lines.length - fails.length) / lines.length;
  if (share >= LEAST_RIGHT) return { pass: true, fails, share };
  return { pass: false, fails, share, mistake: 'wrong voices' };
}
