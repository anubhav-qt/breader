import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AiStatus, AiWork } from '@breader/shared/ai';
import { describe, expect, it, vi } from 'vitest';

/* What a reader sees of a book's progress: the meter's dots, and the major steps under it. */

vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>();
  const useSyncExternalStore = <T>(on: (f: () => void) => () => void, get: () => T) => react.useSyncExternalStore(on, get, get);
  return { ...react, useSyncExternalStore };
});
vi.mock('../design/round', () => ({ useRound: () => ({ ai: 'B', fake: 'live' }) }));
vi.mock('../../data/sync', () => ({ hasKey: () => false }));
vi.mock('../../lib/api', () => ({ api: {} }));
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });

const { Meter, SheetAi } = await import('./AiStatus');
const { NOTHING_YET, progressOf } = await import('./progress');

const MARKS_DONE: Partial<AiStatus> = { made: 'a', voices: true };
const work = (task: AiWork['task'], step: string, parts = 0, of = 0): AiWork => ({ task, step, skipped: [], parts, of });
const said = (patch: Partial<AiStatus>) => progressOf({ ...NOTHING_YET, now: [], ...patch });
const draw = renderToStaticMarkup;

/** The meter's dots, each pass apart: # read, o being read, - to come. */
function dots(patch: Partial<AiStatus>) {
  const html = draw(createElement(Meter, { p: said(patch) }));
  const row = html.slice(html.indexOf('ai-meter-dots'), html.indexOf('ai-meter-names'));
  let out = '';
  for (const [, cls] of row.matchAll(/<i class="([^"]*)"/g)) {
    if (cls.includes('is-split')) out += ' ';
    if (cls.includes('is-read')) out += '#';
    else if (cls.includes('is-now')) out += 'o';
    else out += '-';
  }
  return out;
}

/** The top of the voices' sheet in the reader. */
const panel = (patch: Partial<AiStatus>) => draw(createElement(SheetAi, { p: said(patch), book: 'b' }));
const steps = (html: string) => [...html.matchAll(/<li class="(is-\w+)"[^>]*><i aria-hidden="true"><\/i><b>([^<]*)<\/b>(?:<span>([^<]*)<\/span>)?(?:<span class="sr-only">([^<]*)<\/span>)?/g)].map((m) => [m[1], m[2], m[3], m[4]].filter(Boolean).join(' '));

describe('the meter', () => {
  it('is empty while the book waits its turn', () => {
    expect(dots({})).toBe('--- ------------ ------ -------');
  });

  it('lights each pass by how much of it is done, and blinks at the next dot', () => {
    expect(dots({ now: [work('marks', 'research')] })).toBe('o-- ------------ ------ -------');
    expect(dots({ now: [work('marks', 'mark', 12, 24)] })).toBe('### ####o------- ------ -------');
    expect(dots({ ...MARKS_DONE, music: true, now: [work('notes', 'write', 23, 24)] })).toBe('### ############ ###### #####o-');
  });

  it('keeps what is done lit while the rest waits', () => {
    expect(dots(MARKS_DONE)).toBe('### ############ ------ -------');
  });

  it('shows two passes at once, though the later one is ahead', () => {
    expect(dots({ ...MARKS_DONE, now: [work('music', 'gather'), work('notes', 'write', 12, 24)] })).toBe('### ############ o----- ###o---');
  });

  it('is full once all is ready', () => {
    expect(dots({ made: 'a', voices: true, music: true, revisit: true })).toBe('### ############ ###### #######');
  });
});

describe('the steps under it', () => {
  it('say what is done, being done and to come, with the count beside the one being done', () => {
    expect(steps(panel({ ...MARKS_DONE, music: true, now: [work('notes', 'write', 23, 24)] }))).toEqual([
      'is-done Researching it on the web Done',
      'is-done Reading the cast from the book Done',
      'is-done Marking who speaks, part by part Done',
      'is-done Casting the voices Done',
      'is-done Gathering the soundtrack Done',
      'is-done Scoring, part by part Done',
      'is-done Listing who’s who Done',
      'is-now Writing notes, part by part 23/24',
      'is-wait Reading them over',
    ]);
  });

  it('tell a screen reader which one is being done, and no other', () => {
    const html = panel({ now: [work('marks', 'mark', 12, 24)] });
    const current = [...html.matchAll(/<li class="[^"]*" aria-current="step"><i aria-hidden="true"><\/i><b>([^<]*)/g)].map((m) => m[1]);
    expect(current).toEqual(['Marking who speaks, part by part']);
  });

  it('are all to come while it waits', () => {
    expect(steps(panel({}))).toHaveLength(9);
    expect(panel({})).not.toMatch(/is-(done|now)"/);
  });

  it('go once all is ready', () => {
    const html = panel({ made: 'a', voices: true, music: true, revisit: true });
    expect(html).not.toContain('ai-major');
    expect(html).toContain('All ready');
  });
});
