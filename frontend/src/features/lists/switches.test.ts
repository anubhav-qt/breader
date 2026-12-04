import { describe, expect, it } from 'vitest';
import { withSwitch, type TrackerPrefs } from '@breader/shared/trackers';

const off: TrackerPrefs = { sync: false, auto: false, all: false, adult: false };

describe('the sync switches', () => {
  it('turns Auto Sync on as Sync is turned on', () => {
    expect(withSwitch(off, 'sync', true)).toEqual({ ...off, sync: true, auto: true });
  });

  it('lets the reader turn Auto Sync off after, and keeps it off', () => {
    const on = withSwitch(withSwitch(off, 'sync', true), 'auto', false);
    expect(on).toEqual({ ...off, sync: true, auto: false });
    expect(withSwitch(on, 'all', true)).toEqual({ ...off, sync: true, auto: false, all: true });
  });

  it('leaves Auto Sync as it is when Sync is turned off', () => {
    expect(withSwitch({ ...off, sync: true, auto: true }, 'sync', false)).toEqual({ ...off, auto: true });
    expect(withSwitch({ ...off, sync: true }, 'sync', false)).toEqual(off);
  });
});
