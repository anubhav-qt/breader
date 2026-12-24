import { describe, expect, it } from 'vitest';
import type { AiWork } from '@breader/shared/ai';
import { AI_PHASES, bookProgress, STEPS } from '@breader/shared/steps';

/* How far a book has got, from what's done and what the marker is on (shared/src/steps.ts). */

const NOTHING = { marks: false, music: false, notes: false };
const work = (task: AiWork['task'], step: string, parts = 0, of = 0, skipped: string[] = []): AiWork => ({ task, step, skipped, parts, of });
const states = (p: ReturnType<typeof bookProgress>) => p.steps.map((s) => `${s.id} ${s.state}`);
const stateOf = (p: ReturnType<typeof bookProgress>, id: string) => p.steps.find((s) => s.id === id)?.state;

describe('the steps', () => {
  it('make up the whole book', () => {
    const all = Object.values(STEPS).flat();
    expect(all.reduce((sum, s) => sum + s.share, 0)).toBe(100);
  });

  it('have a major one in every pass, and a key only once in a task', () => {
    const all = Object.values(STEPS).flat();
    for (const phase of AI_PHASES) expect(all.some((s) => s.phase === phase && s.major)).toBe(true);
    for (const steps of Object.values(STEPS)) expect(new Set(steps.map((s) => s.key)).size).toBe(steps.length);
  });
});

describe('a step the marker skips', () => {
  it('stays out of the list once its task is done, while another goes on', () => {
    const marking = bookProgress(NOTHING, [work('marks', 'mark', 2, 5, ['research'])]);
    const scoring = bookProgress({ ...NOTHING, marks: true }, [work('music', 'score', 1, 5, ['research'])]);
    expect(stateOf(marking, 'marks.research')).toBeUndefined();
    expect(stateOf(scoring, 'marks.research')).toBeUndefined();
    expect(scoring.steps.map((s) => s.id)).toEqual(marking.steps.map((s) => s.id));
  });
});

describe('how far a book has got', () => {
  it('is nothing while it waits its turn', () => {
    const p = bookProgress(NOTHING, []);
    expect(p.percent).toBe(0);
    expect(p.phases).toEqual({ cast: 0, marks: 0, music: 0, notes: 0 });
    expect(p.steps.every((s) => s.state === 'wait')).toBe(true);
  });

  it('is everything once all three are done', () => {
    const p = bookProgress({ marks: true, music: true, notes: true }, []);
    expect(p.percent).toBe(100);
    expect(p.phases).toEqual({ cast: 1, marks: 1, music: 1, notes: 1 });
    expect(p.steps.every((s) => s.state === 'done')).toBe(true);
  });

  it('keeps what is done while the next task waits', () => {
    const p = bookProgress({ marks: true, music: false, notes: false }, []);
    expect(p.percent).toBe(55);
    expect(p.phases).toEqual({ cast: 1, marks: 1, music: 0, notes: 0 });
    expect(p.steps.some((s) => s.state === 'now')).toBe(false);
  });

  it('ticks the steps before the one it is on, and says how many parts are done', () => {
    const p = bookProgress({ marks: true, music: true, notes: false }, [work('notes', 'write', 23, 24)]);
    expect(states(p)).toEqual([
      'marks.research done', 'marks.cast done', 'marks.mark done', 'marks.voices done',
      'music.gather done', 'music.score done',
      'notes.roster done', 'notes.write now', 'notes.review wait',
    ]);
    expect(p.steps.find((s) => s.state === 'now')).toMatchObject({ parts: 23, of: 24 });
    expect(p.percent).toBe(93);
  });

  it('moves on with every part', () => {
    const at = (parts: number) => bookProgress(NOTHING, [work('marks', 'mark', parts, 10)]).percent;
    expect(at(0)).toBe(12);
    expect(at(5)).toBe(28);
    expect(at(10)).toBe(44);
  });

  it('shows a small step as the major one before it, with no parts', () => {
    const p = bookProgress(NOTHING, [work('marks', 'redo', 1, 3)]);
    expect(stateOf(p, 'marks.mark')).toBe('now');
    expect(stateOf(p, 'marks.voices')).toBe('wait');
    expect(p.steps.find((s) => s.state === 'now')?.of).toBeUndefined();
  });

  it('shows the first major step before any is reached, or on a step it does not know', () => {
    expect(stateOf(bookProgress(NOTHING, [work('music', 'fetch')]), 'music.gather')).toBe('now');
    expect(stateOf(bookProgress(NOTHING, [work('music', 'read')]), 'music.gather')).toBe('now');
  });

  it('leaves out a step it does not take', () => {
    const p = bookProgress(NOTHING, [work('marks', 'cast', 0, 0, ['research'])]);
    expect(stateOf(p, 'marks.research')).toBeUndefined();
    expect(stateOf(p, 'marks.cast')).toBe('now');
  });

  it('follows two tasks at once', () => {
    const p = bookProgress({ marks: true, music: false, notes: false }, [work('music', 'score', 1, 7), work('notes', 'roster')]);
    expect(p.steps.filter((s) => s.state === 'now').map((s) => s.id)).toEqual(['music.score', 'notes.roster']);
  });

  it('keeps a task done while the marker does it again', () => {
    const p = bookProgress({ marks: true, music: true, notes: true }, [work('marks', 'cast')]);
    expect(p.percent).toBe(100);
    expect(p.steps.every((s) => s.state === 'done')).toBe(true);
  });

  it('keeps all of a done task counted while the marker does it again', () => {
    const p = bookProgress({ marks: true, music: false, notes: false }, [work('marks', 'cast')]);
    expect(p.percent).toBe(55);
    expect(p.phases).toMatchObject({ cast: 1, marks: 1 });
  });

  it('counts nothing for a step it does not know', () => {
    expect(bookProgress(NOTHING, [work('marks', 'dream', 5, 10)]).phases).toEqual({ cast: 0, marks: 0, music: 0, notes: 0 });
  });

  it('counts a step once, though more parts are said than it has', () => {
    const p = bookProgress(NOTHING, [work('marks', 'mark', 30, 10)]);
    expect(p.percent).toBe(44);
    expect(p.phases.marks).toBeLessThan(1);
  });

  it('never says 100 before everything is done', () => {
    const p = bookProgress({ marks: true, music: true, notes: false }, [work('notes', 'save', 9, 9)]);
    expect(p.percent).toBe(99);
  });
});
