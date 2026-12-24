import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiAccount } from '@breader/shared/accounts';
import type { ExtensionAdminRow, ExtensionState } from '@breader/shared/extensions';
import type { FeedbackItem } from '@breader/shared/feedback';
import type { Infra } from '@breader/shared/infra';
import { markSaid, marksOf, markText, type MarkFacts } from './marks';
import type { Job, Marker, Snapshot, Waiting, Working } from './types';

/* The top bar's marks: a number for Marker, Feedback and Sources, a dot for Health, Accounts and Infra. */

const NOW = new Date('2026-12-10T12:00:00Z').getTime();
const at = (s: number) => new Date(NOW + s * 1000).toISOString();

// Infra's view reads the clock itself (infraView.ts), so the test day is pinned for it too.
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

function calmSnap(): Snapshot {
  return {
    status: {
      server: { role: 'laptop', release: 'abc', uptimeSeconds: 7200, sentry: true },
      request: { ip: '1.2.3.4', from: 'here', headers: {} },
      supabase: { bytes: 100e6, freeBytes: 500e6, timeline: null },
      feed: { rows: 12, unread: 0, oldest_unread: null, ack: 1 },
      copy: { lag: 2, loaded_at: at(-3600) },
      libraries: null,
      books: null,
      files: { byStatus: [], freeBytes: 10e9 },
      trackerAsks: 0,
      jobs: [job('backup', { last_ok_at: at(-60) })],
    },
    marker: marker([], []),
    health: undefined,
    accounts: [account(null)],
    infra: calmInfra(),
  };
}

function job(name: string, more: Partial<Job> = {}): Job {
  return { name, last_ok_at: null, last_error: null, last_error_at: null, running: false, off: false, ...more };
}

function marker(working: Working[], queue: Waiting[]): Marker {
  return { at: at(-5), books: 0, finished: 0, working, queue, settings: {} as Marker['settings'] };
}

const working = (id: string) => ({ id, title: id, task: 'marks' }) as Working;
const waiting = (id: string, more: Partial<Waiting> = {}): Waiting => ({ id, title: id, task: 'music', ...more });

function account(problem: string | null): AiAccount {
  return { id: 'a', kind: 'codex', name: 'a@b', problem, usage: null, priority: 0 };
}

function calmInfra(): Infra {
  return {
    at: at(0),
    servers: {
      home: { state: 'up', release: 'abc', heardAt: at(-10), startedAt: at(-3600) },
      gcp: { state: 'up', release: 'abc', heardAt: at(-10), startedAt: at(-3600), egress: { usedMb: 10, limitMb: 800 } },
      azure: { state: 'asleep', release: 'abc', heardAt: at(-86400) },
    },
    copies: [{ name: 'laptop', where: 'home', behind: 0 }],
    r2: { bytes: 1e9, limitBytes: 9e9, writes: 1000, writeLimit: 900_000 },
    watcher: { lastAsked: at(-30), missed: 0 },
    modal: { up: false, done: 0 },
  };
}

function feedback(id: number, done: boolean): FeedbackItem {
  return { id, at: NOW, kind: 'feature', body: 'x', picks: {}, pictures: [], library: null, release: null, working: false, done, reply: null, toldWorking: false, toldDone: false };
}

function source(state: ExtensionState): ExtensionAdminRow {
  return { state, trial: null, fails: 0, libraries: 0, installed: false, asks: [] } as unknown as ExtensionAdminRow;
}

function facts(snap: Snapshot, more: Partial<MarkFacts> = {}): MarkFacts {
  return { snap, feedback: [], sources: [], now: NOW, ...more };
}

describe('a calm page', () => {
  it('marks no part', () => {
    const marks = marksOf(facts(calmSnap()));
    expect(Object.values(marks)).toEqual([null, null, null, null, null, null]);
  });

  it('marks nothing before the lists come', () => {
    const marks = marksOf(facts(calmSnap(), { feedback: null, sources: null }));
    expect(marks.feedback).toBeNull();
    expect(marks.sources).toBeNull();
  });
});

describe('Marker', () => {
  it('counts the books worked on and the books waiting', () => {
    const snap = calmSnap();
    snap.marker = marker([working('a'), working('b')], [waiting('c'), waiting('d', { held: true }), waiting('e', { failed: { times: 2, next: at(60), why: 'x' } })]);
    expect(marksOf(facts(snap)).marker).toEqual({ kind: 'count', n: 5 });
  });

  it('counts a book waiting with nothing being worked on', () => {
    const snap = calmSnap();
    snap.marker = marker([], [waiting('c')]);
    expect(marksOf(facts(snap)).marker).toEqual({ kind: 'count', n: 1 });
  });

  it('has no mark where the marker does not run', () => {
    const snap = calmSnap();
    snap.marker = null;
    expect(marksOf(facts(snap)).marker).toBeNull();
  });
});

describe('Health', () => {
  const dotWhen = (change: (s: Snapshot) => void) => {
    const snap = calmSnap();
    change(snap);
    return marksOf(facts(snap)).health;
  };

  it('dots a database down', () => {
    expect(dotWhen((s) => (s.status.supabase = null))).toEqual({ kind: 'dot' });
  });

  it('dots a database over 80% full, and not at 80%', () => {
    expect(dotWhen((s) => (s.status.supabase!.bytes = 401e6))).toEqual({ kind: 'dot' });
    expect(dotWhen((s) => (s.status.supabase!.bytes = 400e6))).toBeNull();
  });

  it('dots the copy down, or over a minute behind', () => {
    expect(dotWhen((s) => (s.status.copy = { lag: null, loaded_at: null, down: true }))).toEqual({ kind: 'dot' });
    expect(dotWhen((s) => (s.status.copy!.lag = 61))).toEqual({ kind: 'dot' });
    expect(dotWhen((s) => (s.status.copy!.lag = 60))).toBeNull();
  });

  it('dots changes not read for over 10 minutes, or never', () => {
    expect(dotWhen((s) => (s.status.feed!.ack = 601))).toEqual({ kind: 'dot' });
    expect(dotWhen((s) => (s.status.feed!.ack = null))).toEqual({ kind: 'dot' });
    expect(dotWhen((s) => (s.status.feed!.ack = 600))).toBeNull();
  });

  it('dots Sentry off', () => {
    expect(dotWhen((s) => (s.status.server.sentry = false))).toEqual({ kind: 'dot' });
  });

  it('dots a job whose last run failed', () => {
    expect(dotWhen((s) => s.status.jobs.push(job('clean-up', { last_error_at: at(-10), last_ok_at: at(-100), last_error: 'x' })))).toEqual({ kind: 'dot' });
    expect(dotWhen((s) => s.status.jobs.push(job('clean-up', { last_error_at: at(-10), last_error: 'x' })))).toEqual({ kind: 'dot' });
  });

  it('leaves a job that ran fine since it failed, one switched off, and the marker own', () => {
    expect(dotWhen((s) => s.status.jobs.push(job('clean-up', { last_error_at: at(-100), last_ok_at: at(-10), last_error: 'x' })))).toBeNull();
    expect(dotWhen((s) => s.status.jobs.push(job('clean-up', { last_error_at: at(-10), last_error: 'x', off: true })))).toBeNull();
    expect(dotWhen((s) => s.status.jobs.push(job('ai-marker', { last_error_at: at(-10), last_error: 'x' })))).toBeNull();
  });

  it('dots the AI marker silent', () => {
    expect(dotWhen((s) => (s.marker!.at = at(-3600)))).toEqual({ kind: 'dot' });
  });
});

describe('Accounts', () => {
  it('dots an account with a problem', () => {
    const snap = calmSnap();
    snap.accounts = [account(null), account('signed out')];
    expect(marksOf(facts(snap)).accounts).toEqual({ kind: 'dot' });
  });

  it('dots Codex out of its limits', () => {
    const snap = calmSnap();
    snap.marker!.limitedUntil = at(3600);
    expect(marksOf(facts(snap)).accounts).toEqual({ kind: 'dot' });
  });

  it('has no mark with no accounts listed', () => {
    const snap = calmSnap();
    snap.accounts = null;
    expect(marksOf(facts(snap)).accounts).toBeNull();
  });
});

describe('Feedback', () => {
  it('counts what is not Done', () => {
    const list = [feedback(1, false), feedback(2, true), feedback(3, false)];
    expect(marksOf(facts(calmSnap(), { feedback: list })).feedback).toEqual({ kind: 'count', n: 2 });
  });

  it('has no mark when all is Done', () => {
    expect(marksOf(facts(calmSnap(), { feedback: [feedback(1, true)] })).feedback).toBeNull();
  });
});

describe('Infra', () => {
  it('dots a server down', () => {
    const snap = calmSnap();
    snap.infra!.servers.home = { state: 'down', release: 'abc', heardAt: at(-900) };
    expect(marksOf(facts(snap)).infra).toEqual({ kind: 'dot' });
  });

  it('has no mark from a server that does not report the infra', () => {
    const snap = calmSnap();
    snap.infra = undefined;
    expect(marksOf(facts(snap)).infra).toBeNull();
  });
});

describe('Sources', () => {
  it('counts the sources to pick and the trackers asked for', () => {
    const snap = calmSnap();
    snap.status.trackerAsks = 2;
    const rows = [source('new'), source('queued'), source('passed'), source('failed'), source('approved'), source('off'), source('refused')];
    expect(marksOf(facts(snap, { sources: rows })).sources).toEqual({ kind: 'count', n: 6 });
  });

  it('counts the trackers alone while the sources have not come, or an older server says none', () => {
    const snap = calmSnap();
    snap.status.trackerAsks = 3;
    expect(marksOf(facts(snap, { sources: null })).sources).toEqual({ kind: 'count', n: 3 });
    snap.status.trackerAsks = undefined;
    expect(marksOf(facts(snap, { sources: [source('new')] })).sources).toEqual({ kind: 'count', n: 1 });
  });
  it('counts the languages asked for too, and none from an older server', () => {
    const snap = calmSnap();
    snap.status.trackerAsks = 1;
    snap.status.languageAsks = 2;
    expect(marksOf(facts(snap, { sources: [source('new')] })).sources).toEqual({ kind: 'count', n: 4 });
    snap.status.languageAsks = undefined;
    expect(marksOf(facts(snap, { sources: [source('new')] })).sources).toEqual({ kind: 'count', n: 2 });
  });
});

describe('how a mark reads', () => {
  it('shows up to 99, then 99+', () => {
    expect(markText(1)).toBe('1');
    expect(markText(99)).toBe('99');
    expect(markText(100)).toBe('99+');
  });

  it('says the whole number in words', () => {
    expect(markSaid('marker', { kind: 'count', n: 1 })).toBe(', 1 book');
    expect(markSaid('marker', { kind: 'count', n: 150 })).toBe(', 150 books');
    expect(markSaid('feedback', { kind: 'count', n: 3 })).toBe(', 3 open');
    expect(markSaid('sources', { kind: 'count', n: 4 })).toBe(', 4 to look at');
    expect(markSaid('health', { kind: 'dot' })).toBe(', needs a look');
  });
});
