import { describe, expect, it, vi } from 'vitest';

// The design strip and the server read the page's address and session: not here.
vi.mock('../design/round', () => ({ useRound: () => ({}), roundNow: () => ({}) }));
vi.mock('../../data/sync', () => ({ hasKey: () => false }));
vi.mock('../../lib/api', () => ({ api: {} }));

const { fakeProgress, unsaid } = await import('./progress');
type AiProgress = import('./progress').AiProgress;

/*
 * The ready line says each part once per book (useNowReady): what's ready and not said before, and
 * nothing while the first look is made up.
 */

const done = fakeProgress('a', true, 'ready');

function readyOnly(...on: Array<keyof AiProgress['features']>): AiProgress {
  const p: AiProgress = { stage: 'working', features: { two: 'waiting', cast: 'waiting', music: 'waiting', revisit: 'waiting' } };
  for (const f of on) p.features[f] = 'ready';
  return p;
}

describe('unsaid', () => {
  it('says every ready part on a first open', () => {
    expect(unsaid(done)).toEqual(['two', 'cast', 'music', 'revisit']);
  });

  it('says nothing already said', () => {
    expect(unsaid(done, ['two', 'cast', 'music', 'revisit'])).toEqual([]);
  });

  it('says only the part that became ready since', () => {
    expect(unsaid(readyOnly('two', 'cast', 'music'), ['two', 'cast'])).toEqual(['music']);
  });

  it('says nothing while the first look is made up', () => {
    expect(unsaid({ ...done, known: false })).toEqual([]);
  });

  it('says nothing when no part is ready', () => {
    expect(unsaid(readyOnly())).toEqual([]);
  });
});
