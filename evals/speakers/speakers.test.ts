import { afterAll, describe, expect, it, vi } from 'vitest';
import { runEval, type EvalSet } from '../shared/run.ts';
import { gradeLines, NARRATOR, readerOf, type Heard, type Line, type Marked } from './grade.ts';
import { bookOf, placeOf, tools } from './mark.ts';
import { parasIn, pretendMarks } from './pretend.ts';
import { speakerSet, type SpeakerCase } from './set.ts';

const realFetch = globalThis.fetch;
// The set puts its own in place of it.
afterAll(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
});
vi.stubEnv('NVIDIA_NIM_API_KEY', 'pretend');

const TEXT = '“She told me, ‘never come back,’ and left,” said Marlo.';
const mark = (words: string, who: string, think = false): Marked => ({ start: TEXT.indexOf(words), end: TEXT.indexOf(words) + words.length, who, think });
const reads = (words: string, ...spans: Marked[]) => readerOf(TEXT, spans, TEXT.indexOf(words), TEXT.indexOf(words) + words.length);

describe('who reads a line', () => {
  it('is whoever has most of its letters, a mark a little long or short still theirs', () => {
    const spans = [mark('She told me, ', 'marlo'), mark('‘never come back,’', 'elena'), mark(' and left,', 'marlo')];
    expect(reads('She told me', ...spans)).toEqual({ who: 'marlo', think: false });
    expect(reads('never come back', ...spans)).toEqual({ who: 'elena', think: false });
    expect(reads('never come back', mark('never come', 'elena'), mark('back', 'marlo')).who).toBe('elena');
    expect(reads('never come back', mark('come back', 'elena', true))).toEqual({ who: 'elena', think: true });
  });

  it('is the narrator where no one is marked', () => {
    expect(reads('said Marlo', mark('She told me', 'marlo')).who).toBe(NARRATOR);
    expect(reads('never come back').who).toBe(NARRATOR);
  });
});

describe('the who says what grader', () => {
  const ten: Line[] = Array.from({ length: 10 }, (_, i) => ({ words: `line ${i}`, who: 'marlo' }));
  const heard = (who: string, think = false): Heard => ({ who, think });
  const marlo = ten.map(() => heard('marlo'));

  it('passes every line right, and one wrong in ten', () => {
    expect(gradeLines(ten, marlo)).toEqual({ pass: true, fails: [], share: 1 });
    const one = gradeLines(ten, [heard('elena'), ...marlo.slice(1)]);
    expect(one).toMatchObject({ pass: true, share: 0.9, fails: ['“line 0” is read by elena, not marlo'] });
  });

  it('fails two wrong in ten, and one in a short passage', () => {
    expect(gradeLines(ten, [heard('elena'), heard('-'), ...marlo.slice(2)])).toMatchObject({ pass: false, share: 0.8, mistake: 'wrong voices' });
    expect(gradeLines(ten.slice(0, 4), [heard('elena'), ...marlo.slice(0, 3)]).pass).toBe(false);
  });

  it('takes any of several who are right, and no one else', () => {
    const line: Line = { words: 'x', who: ['elena', 'unknown-woman'] };
    expect(gradeLines([line], [heard('unknown-woman')]).pass).toBe(true);
    expect(gradeLines([line], [heard('unknown')]).pass).toBe(false);
  });

  it('fails a thought not marked as one, and lines that were never looked at', () => {
    const thought: Line = { words: 'x', who: 'elena', think: true };
    expect(gradeLines([thought], [heard('elena', true)]).pass).toBe(true);
    expect(gradeLines([thought], [heard('elena')])).toMatchObject({ pass: false, fails: ['“x” isn’t marked as a thought'] });
    expect(gradeLines(ten, [])).toMatchObject({ pass: false, share: 0 });
  });

  it('fails speech marked as a thought', () => {
    const said: Line = { words: 'x', who: 'elena' };
    expect(gradeLines([said], [heard('elena', true)])).toMatchObject({ pass: false, fails: ['“x” is marked as a thought, but it’s said aloud'] });
  });
});

describe('the pretend model', () => {
  it('reads the paragraphs and quote numbers off the prompt', () => {
    const prompt = '# Mark part 1\n\n[0:0] ⟨1⟩“Go,”⟨/1⟩ she said. ⟨2⟩“Now.”⟨/2⟩\n\n[0:1] He went.  ⟪check: a note⟫\n\n# Its quotes\n\n[9:9] not this';
    expect(parasIn(prompt)).toEqual([
      { at: '0:0', text: '“Go,” she said. “Now.”', quotes: [{ id: '0:0.1', words: '“Go,”' }, { id: '0:0.2', words: '“Now.”' }] },
      { at: '0:1', text: 'He went.', quotes: [] },
    ]);
  });
});

/** The lines a run of the set prints. */
async function printedBy(set: EvalSet<SpeakerCase, Heard[]>, ...argv: string[]) {
  const lines: string[] = [];
  const code = await runEval(set, argv, (line) => lines.push(line));
  return { code, lines, text: lines.join('\n') };
}

/** The set with a model that says this. */
const saying = (say: (c: SpeakerCase, prompt: string) => string) => ({ ...speakerSet, pretend: (c: SpeakerCase, _right: boolean, prompt: string) => say(c, prompt) });

describe('marking a passage', () => {
  const one = ['--pretend', 'right', '--runs', '1', '--only', 'tags-plain'];

  it('finishes a quote the model leaves out as an unknown voice, which fails', async () => {
    const forgetful = saying((c, prompt) => {
      const answer = pretendMarks(c, true, prompt);
      if (!prompt.includes('# Mark part 1')) return answer;
      return answer.split('\n').slice(0, -1).join('\n');
    });
    const { text } = await printedBy(forgetful, ...one);
    expect(text).toContain('“They always are” is read by unknown, not marlo');
  });

  it('counts nonsense as no answer', async () => {
    const { text } = await printedBy(saying(() => 'I would rather not say.'), ...one);
    expect(text).toMatch(/FAIL tags-plain .*no answer: .*part 1: no answer/);
  });

  it('asks for the key before anything else', async () => {
    vi.stubEnv('NVIDIA_NIM_API_KEY', '');
    const { code, text } = await printedBy(speakerSet);
    vi.stubEnv('NVIDIA_NIM_API_KEY', 'pretend');
    expect(code).toBe(1);
    expect(text).toContain('NVIDIA_NIM_API_KEY isn’t set');
  });
});

describe('the who says what cases', () => {
  it('each have lines found once in the passage, one for every paragraph with a quote, said by people in the cast', async () => {
    const { castOf } = await tools();
    expect(new Set(speakerSet.cases.map((c) => c.id)).size).toBe(speakerSet.cases.length);
    for (const c of speakerSet.cases) {
      const book = await bookOf(c);
      const placed = c.lines.map((line) => placeOf(book, line.words));
      for (const quote of book.segs) {
        expect(placed.some((at) => at.s === quote.s && at.b === quote.b), `${c.id}, paragraph ${quote.b}`).toBe(true);
      }
      const known = [NARRATOR, ...castOf(book).people.map((p) => p.id)];
      for (const line of c.lines) for (const id of [line.who].flat()) expect(known, c.id).toContain(id);
      expect(castOf(book).people.filter((p) => !p.generic), c.id).toHaveLength(c.cast.length);
    }
  });

  it('all pass with a model that’s right, and all fail with one that’s wrong', async () => {
    const right = await printedBy(speakerSet, '--pretend', 'right', '--runs', '1');
    expect(right.lines.filter((l) => l.startsWith('FAIL'))).toEqual([]);
    expect(right.text).toContain('score 100  parts right 100.0%');
    const wrong = await printedBy(speakerSet, '--pretend', 'wrong', '--runs', '1');
    expect(wrong.lines.filter((l) => l.startsWith('FAIL'))).toHaveLength(speakerSet.cases.length);
  });
});
