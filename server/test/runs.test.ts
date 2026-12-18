import { ADMIN_DEFAULTS } from '@breader/shared';
import { MARKER_BEAT, MARKER_PROCESS, MARKER_STOP } from '@breader/shared/health';
import { describe, expect, it } from 'vitest';
import { healthOf, jobRows, jobsOf } from '../src/lib/admin-live.ts';
import { recordError, recordLive, recordOk, recordWell } from '../src/jobs/runs.ts';
import { primary } from './helpers.ts';

/*
 * What goes into job_runs is always taken by Postgres, even with half an emoji or a \u0000 in it,
 * and the marker's health rows reach the admin page as its health, not as jobs.
 */

const pool = primary.pool;
const detailOf = async (name: string) => (await pool.query('SELECT detail, last_error FROM job_runs WHERE name = $1', [name])).rows[0];

describe('job_runs', () => {
  it('takes text with half an emoji or a \\u0000 in it, as �, and without the \\u0000', async () => {
    // A log line cut in the middle of an emoji, as the marker's live view had on 2026-11-30.
    const cutLine = 'she said 😀'.slice(0, 10);
    await recordLive(pool, 'test-live', { log: [{ text: cutLine }, { text: 'a\u0000b' }], ['key\ud800']: 1 });
    expect((await detailOf('test-live')).detail).toEqual({ log: [{ text: 'she said �' }, { text: 'ab' }], 'key�': 1 });
    await recordOk(pool, 'test-ok', { text: 'end \udc00' });
    expect((await detailOf('test-ok')).detail).toEqual({ text: 'end �' });
    await recordError(pool, 'test-error', new Error(`bad \ud83d and \u0000 here`));
    expect((await detailOf('test-error')).last_error).toBe('bad � and  here');
  });

  it('a clean run with nothing to say ends a failure, and changes nothing else', async () => {
    const runOf = async (name: string) => (await pool.query('SELECT last_ok_at, last_error_at, detail FROM job_runs WHERE name = $1', [name])).rows[0];
    await recordOk(pool, 'test-well', { installed: 2 });
    const worked = await runOf('test-well');
    // Not failing: left as it was.
    await recordWell(pool, 'test-well');
    expect(await runOf('test-well')).toEqual(worked);
    // Failed since: it works again, and still says what it last did.
    await recordError(pool, 'test-well', new Error('fetch failed'));
    await pool.query(`UPDATE job_runs SET last_ok_at = now() - interval '2 minutes', last_error_at = now() - interval '1 minute' WHERE name = 'test-well'`);
    await recordWell(pool, 'test-well');
    const well = await runOf('test-well');
    expect(well.last_ok_at.getTime()).toBeGreaterThan(well.last_error_at.getTime());
    expect(well.detail).toEqual({ installed: 2 });
    // Failed at its first run, so it never worked before.
    await recordError(pool, 'test-well-first', new Error('fetch failed'));
    await recordWell(pool, 'test-well-first');
    expect((await runOf('test-well-first')).last_ok_at).not.toBeNull();
    // Another job's failure is its own.
    await recordError(pool, 'test-well-other', new Error('fetch failed'));
    await recordWell(pool, 'test-well');
    expect((await runOf('test-well-other')).last_ok_at).toBeNull();
  });

  it('the marker\'s heartbeat, process and last stop are its health, not jobs', async () => {
    const beat = { at: '2026-11-30T06:00:00.000Z', pid: 7, up: '2026-11-30T05:00:00.000Z', lagMs: 0, liveAt: null, troubles: [], calls: [] };
    const process = { at: '2026-11-30T06:00:00.000Z', running: true, pid: 7, since: '2026-11-30T05:00:00.000Z', starts: 1 };
    const stop = { at: '2026-11-30T04:59:00.000Z', why: 'SIGTERM', pid: 6, up: '2026-11-30T04:00:00.000Z', books: [], calls: [] };
    await recordLive(pool, MARKER_BEAT, beat);
    await recordLive(pool, MARKER_PROCESS, process);
    await recordLive(pool, MARKER_STOP, stop);
    const rows = await jobRows(pool);
    expect(healthOf(rows)).toEqual({ beat, process, stop });
    const names = jobsOf(rows, ADMIN_DEFAULTS).map((j) => j.name);
    expect(names).not.toContain(MARKER_BEAT);
    expect(names).not.toContain(MARKER_PROCESS);
    expect(names).not.toContain(MARKER_STOP);
    expect(names).toContain('test-live');
  });

  it('with no health rows, each part is null', () => {
    expect(healthOf([])).toEqual({ beat: null, process: null, stop: null });
  });
});
