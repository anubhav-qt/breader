import type { Line } from './grade.ts';
import type { Passage } from './mark.ts';

/*
 * A pretend model for the marker: answers with a part's marks as a model writes them, from what
 * the case says is right, or with someone else on every line. It reads the prompt it's sent, as a
 * model does, for the paragraphs and their quotes' numbers.
 */

/** A quote as the prompt numbers it: 0:2.1 and its words. */
interface Quoted {
  id: string;
  words: string;
}

interface Para {
  at: string;
  text: string;
  quotes: Quoted[];
}

/** The part's paragraphs, from "# Mark part 1" on: [0:2] ⟨1⟩“Go,”⟨/1⟩ she said. */
export function parasIn(prompt: string): Para[] {
  const part = prompt.slice(prompt.indexOf('# Mark part 1'), prompt.indexOf('# Its quotes'));
  return [...part.matchAll(/^\[(\d+:\d+)\] (.*)$/gm)].map(([, at, body]) => {
    const quotes = [...body.matchAll(/⟨(\d+)⟩(.*?)⟨\/\1⟩/g)].map(([, n, words]) => ({ id: `${at}.${n}`, words }));
    const text = body.replace(/⟨\/?\d+⟩/g, '').replace(/ {2}⟪.*$/, '');
    return { at, text, quotes };
  });
}

/** Who a pretend model says reads a line: the first who's right, or someone who isn't. */
function sayer(p: Passage, line: Line, right: boolean): string {
  const ok = [line.who].flat();
  if (right) return ok[0];
  const people = p.cast.map((c) => c.split(' ')[1]);
  return people.find((id) => !ok.includes(id)) ?? 'crowd';
}

/** A marks answer for the passage. */
function marksOf(p: Passage, right: boolean, paras: Para[]): string {
  const out = ['narrator third'];
  for (const para of paras) {
    const here = p.lines.filter((line) => para.text.includes(line.words));
    const flag = (line: Line) => (line.think ? ' think' : '');
    for (const quote of para.quotes) {
      // One with no line of its own is the same person's as the rest of its paragraph.
      const spoken = here.filter((line) => !line.inside);
      const line = spoken.find((x) => quote.words.includes(x.words)) ?? spoken[0];
      out.push(`${quote.id} ${sayer(p, line, right)}${flag(line)}`.replace(/ - think$/, ' -'));
    }
    for (const line of here) {
      const numbered = !line.inside && para.quotes.some((q) => q.words.includes(line.words));
      if (!numbered) out.push(`${para.at} "${line.words}" ${sayer(p, line, right)}${flag(line)}`);
    }
  }
  return out.join('\n');
}

export function pretendMarks(p: Passage, right: boolean, prompt: string): string {
  if (prompt.includes('# Settle these')) {
    // It keeps each line as it was: U1 0:2.1 marlo    (its speech tag names Elena)
    return [...prompt.matchAll(/^(U\d+ .*?)(?: {4}\(.*)?$/gm)].map(([, line]) => line).slice(1).join('\n');
  }
  return marksOf(p, right, parasIn(prompt));
}
