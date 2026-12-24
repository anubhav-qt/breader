import { describe, expect, it } from 'vitest';
import { FEEDBACK_OFTEN, FEEDBACK_WHAT, FEEDBACK_WHERE } from '@breader/shared/feedback';
import { PICKS, picksToSend, withPick } from './picks';

describe('the quick picks', () => {
  it('offer every value the server knows, each once', () => {
    const of = (label: string) => [...PICKS.bug, ...PICKS.feature].filter((p) => p.label === label).flatMap((p) => p.of);
    expect(new Set(of('Where'))).toEqual(new Set(FEEDBACK_WHERE));
    expect(of('What')).toEqual([...FEEDBACK_WHAT]);
    expect(of('How often')).toEqual([...FEEDBACK_OFTEN]);
  });

  it('come off when picked again, and change when another is', () => {
    const picked = withPick({ often: 'once' }, 'where', 'manga');
    expect(picked).toEqual({ often: 'once', where: 'manga' });
    expect(withPick(picked, 'where', 'browse').where).toBe('browse');
    const off = withPick(picked, 'where', 'manga');
    expect(off.where).toBeUndefined();
    expect(off.often).toBe('once');
  });

  it('go with their own kind alone, a bug’s What never with a feature', () => {
    const picked = { where: 'reading', wrong: 'slow', wish: 'easier', often: 'always' } as const;
    expect(picksToSend('bug', picked)).toEqual({ where: 'reading', what: 'slow', often: 'always' });
    expect(picksToSend('feature', picked)).toEqual({ where: 'reading', what: 'easier' });
    expect(picksToSend('bug', withPick(picked, 'where', 'reading'))).toEqual({ what: 'slow', often: 'always' });
  });
});
