import { afterEach, describe, expect, it, vi } from 'vitest';

/*
 * The reporter in Node: Sentry is a spy, and the page's listeners are noted so the test can
 * play an error into them.
 */

const capture = vi.fn();
vi.mock('@breader/shared/report', () => ({ makeReporter: () => ({ capture }) }));

type Listener = (e: unknown) => void;

async function loadReport(reloading: boolean) {
  vi.resetModules();
  capture.mockClear();
  vi.stubEnv('VITE_SENTRY_DSN', 'https://key@sentry.example/1');
  const listeners: Record<string, Listener[]> = {};
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: Listener) => { (listeners[type] ??= []).push(fn); },
  });
  vi.doMock('./stale-build', () => ({ isReloading: () => reloading, reloadsForPiece: () => false }));
  const { report } = await import('./report');
  return { report, listeners };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.doUnmock('./stale-build');
});

describe('report', () => {
  it('sends the app’s own errors', async () => {
    const { report } = await loadReport(false);
    const err = new TypeError('null is not an object');
    report(err);
    expect(capture).toHaveBeenCalledWith(err, undefined);
  });

  it('sends no noise, from report or from a rejection no one caught', async () => {
    const { report, listeners } = await loadReport(false);
    report(new TypeError('Load failed'));
    for (const fn of listeners.unhandledrejection) fn({ reason: 'Object Not Found Matching Id:2, MethodName:update, ParamCount:4' });
    expect(capture).not.toHaveBeenCalled();
  });

  it('sends nothing while the page reloads onto a new build', async () => {
    const { report, listeners } = await loadReport(true);
    report(new TypeError('undefined is not an object (evaluating \'d.sweepKept\')'));
    for (const fn of listeners.unhandledrejection) fn({ reason: new TypeError('x') });
    expect(capture).not.toHaveBeenCalled();
  });
});
