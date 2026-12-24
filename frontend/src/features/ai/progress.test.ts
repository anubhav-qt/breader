import type { AiStatus, AiWork } from '@breader/shared/ai';
import { STEPS } from '@breader/shared/steps';
import { describe, expect, it, vi } from 'vitest';

// The design strip and the server read the page's address and session: not here.
vi.mock('../design/round', () => ({ useRound: () => ({}) }));
vi.mock('../../data/sync', () => ({ hasKey: () => false }));
vi.mock('../../lib/api', () => ({ api: {} }));

const { fakeProgress, NOTHING_YET, progressOf, unsaid } = await import('./progress');
const { stageText } = await import('./words');
type AiProgress = import('./progress').AiProgress;

const writing: AiWork = { task: 'notes', step: 'write', skipped: [], parts: 23, of: 24 };
const said = (patch: Partial<AiStatus>): AiProgress => progressOf({ ...NOTHING_YET, now: [], ...patch });

/* What the server says of a book, as its reader sees it. */

describe('where a book is', () => {
  it('is in line while nothing is being done to it', () => {
    const p = said({});
    expect(p.stage).toBe('queued');
    expect(p.percent).toBe(0);
    expect(p.steps.every((s) => s.state === 'wait')).toBe(true);
    expect(stageText(p)).toBe('In line');
  });

  it('is being read while anything is, saying how far', () => {
    const p = said({ made: 'a', voices: true, music: true, now: [writing] });
    expect(p.stage).toBe('working');
    expect(p.percent).toBe(93);
    expect(stageText(p)).toBe('Reading it · 93%');
    expect(p.steps.find((s) => s.state === 'now')).toMatchObject({ id: 'notes.write', parts: 23, of: 24 });
    expect(p.features).toEqual({ two: 'ready', cast: 'ready', music: 'ready', revisit: 'making' });
  });

  it('keeps what it has while the rest waits its turn', () => {
    const p = said({ made: 'a', voices: true });
    expect(p.stage).toBe('queued');
    expect(p.percent).toBe(55);
    expect(p.phases).toEqual({ cast: 1, marks: 1, music: 0, notes: 0 });
    expect(p.features).toEqual({ two: 'ready', cast: 'ready', music: 'waiting', revisit: 'waiting' });
  });

  it('is done once all three are, though the marker does one again', () => {
    const p = said({ made: 'a', voices: true, music: true, revisit: true, now: [{ ...writing, task: 'marks', step: 'cast' }] });
    expect(p.stage).toBe('done');
    expect(p.percent).toBe(100);
  });

  it('follows two tasks at once', () => {
    const p = said({ made: 'a', voices: true, now: [{ ...writing, task: 'music', step: 'score', parts: 1, of: 7 }, writing] });
    expect(p.features).toEqual({ two: 'ready', cast: 'ready', music: 'making', revisit: 'making' });
    expect(p.steps.filter((s) => s.state === 'now').map((s) => s.id)).toEqual(['music.score', 'notes.write']);
  });

  it('is in line, with what it has, on an older server that never says what is being done', () => {
    const p = progressOf({ made: 'a', voices: true, music: false, revisit: false });
    expect(p.stage).toBe('queued');
    expect(p.percent).toBe(55);
    expect(p.steps.some((s) => s.state === 'now')).toBe(false);
  });
});

describe('the pretend book', () => {
  it('goes through every step in a lap, and never back', () => {
    const met = new Set<string>();
    let furthest = 0;
    for (let ms = 0; ms < 4 * 60_000; ms += 100) {
      const p = fakeProgress('', true, 'working', ms);
      expect(p.stage).toBe('working');
      expect(p.percent).toBeGreaterThanOrEqual(furthest);
      furthest = p.percent;
      for (const s of p.steps) if (s.state === 'now') met.add(s.id);
    }
    const major = Object.values(STEPS).flat().filter((s) => s.major);
    expect(met.size).toBe(major.length);
    expect(furthest).toBe(99);
  });

  it('is off, in line or done as picked', () => {
    expect(fakeProgress('a', false, 'working').stage).toBe('off');
    expect(fakeProgress('a', true, 'off').stage).toBe('off');
    expect(fakeProgress('a', true, 'queued').stage).toBe('queued');
    expect(fakeProgress('a', true, 'ready').stage).toBe('done');
  });
});

describe('a book the AI made nothing of in one of its tasks', () => {
  /** No one speaks in it, and no one's worth a note. */
  const plain: Partial<AiStatus> = { made: 'a', music: true, done: ['marks', 'music', 'notes'] };

  it('is done all the same', () => {
    const p = said(plain);
    expect(p.stage).toBe('done');
    expect(p.percent).toBe(100);
    expect(p.steps.every((s) => s.state === 'done')).toBe(true);
  });

  it('is done though nothing at all was made', () => {
    expect(said({ made: 'a', done: ['marks', 'music', 'notes'] }).stage).toBe('done');
    expect(said({ made: 'a', done: ['marks', 'notes'] }).stage).toBe('queued');
  });

  it('has only what was made of it ready to use', () => {
    expect(unsaid(said(plain))).toEqual(['music']);
  });

  it('has its marks done while its music is made', () => {
    const p = said({ made: 'a', done: ['marks'] });
    expect(p.stage).toBe('queued');
    expect(p.phases.marks).toBe(1);
    expect(p.phases.music).toBe(0);
  });
});

/*
 * The ready line says each part once per book (useNowReady): what's ready and not said before, and
 * nothing while the first look is made up.
 */
describe('unsaid', () => {
  const done = fakeProgress('a', true, 'ready');

  it('says every ready part on a first open', () => {
    expect(unsaid(done)).toEqual(['two', 'cast', 'music', 'revisit']);
  });

  it('says nothing already said', () => {
    expect(unsaid(done, ['two', 'cast', 'music', 'revisit'])).toEqual([]);
  });

  it('says only the part that became ready since', () => {
    expect(unsaid(said({ made: 'a', voices: true, music: true }), ['two', 'cast'])).toEqual(['music']);
  });

  it('says nothing while the first look is made up', () => {
    expect(unsaid({ ...done, known: false })).toEqual([]);
  });

  it('says nothing when no part is ready', () => {
    expect(unsaid(said({}))).toEqual([]);
  });
});
