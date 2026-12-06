import { describe, expect, it } from 'vitest';
import { isNoise } from './noise';

// The words are as Sentry got them.
describe('isNoise', () => {
  it('knows Outlook’s link checker, thrown as words or as an error', () => {
    expect(isNoise('Object Not Found Matching Id:2, MethodName:update, ParamCount:4')).toBe(true);
    expect(isNoise(new Error('Object Not Found Matching Id:17, MethodName:get, ParamCount:1'))).toBe(true);
  });

  it('knows Safari’s fetch that got no answer', () => {
    expect(isNoise(new TypeError('Load failed'))).toBe(true);
  });

  it('keeps the app’s own errors', () => {
    expect(isNoise(new TypeError('undefined is not an object (evaluating \'d.sweepKept\')'))).toBe(false);
    expect(isNoise(new Error('Load failed'))).toBe(false);
    expect(isNoise(new TypeError('Load failed for chapter 3'))).toBe(false);
    expect(isNoise('Object Not Found Matching Id:2')).toBe(false);
    expect(isNoise('Something: Object Not Found Matching Id:2, MethodName:update, ParamCount:4')).toBe(false);
  });

  it('keeps what has no words', () => {
    expect(isNoise(null)).toBe(false);
    expect(isNoise(undefined)).toBe(false);
    expect(isNoise({ message: 'Load failed' })).toBe(false);
  });
});
