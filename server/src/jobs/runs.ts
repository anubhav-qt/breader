import type pg from 'pg';

/*
 * The worker's jobs note how each run went in job_runs, in Supabase, so the status page on either
 * server can show when each last worked and why it last failed, even while the laptop is off.
 * Postgres turns down text holding \u0000, and JSON holding half of an emoji (a string cut in the
 * middle of one), so everything written here is cleaned first (cleanText, jsonFor).
 */

/** Text Postgres takes: half an emoji becomes �, and \u0000 goes. */
export function cleanText(text: string): string {
  return text.toWellFormed().replaceAll('\u0000', '');
}

/** One value inside jsonFor's JSON: a string cleaned, an object's keys cleaned. */
function cleanValue(value: unknown): unknown {
  if (typeof value === 'string') return cleanText(value);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) out[cleanText(key)] = inner;
  return out;
}

/** A value as JSON that Postgres takes: every string and key in it cleaned (cleanText). */
export function jsonFor(value: unknown): string {
  return JSON.stringify(value ?? null, (_key, inner: unknown) => cleanValue(inner));
}

export async function recordOk(pool: pg.Pool, name: string, detail: unknown) {
  await pool.query(
    `INSERT INTO job_runs (name, last_ok_at, detail) VALUES ($1, now(), $2)
     ON CONFLICT (name) DO UPDATE SET last_ok_at = now(), detail = EXCLUDED.detail`,
    [name, jsonFor(detail)],
  );
}

export async function recordError(pool: pg.Pool, name: string, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  await pool.query(
    `INSERT INTO job_runs (name, last_error, last_error_at) VALUES ($1, $2, now())
     ON CONFLICT (name) DO UPDATE SET last_error = EXCLUDED.last_error, last_error_at = now()`,
    [name, cleanText(message.slice(0, 2000))],
  );
}

/**
 * Notes that a job works again after it failed, for a clean run with nothing to say. Its detail stays
 * what it last did. A job that isn't failing is left as it was, so a run each minute writes nothing.
 */
export async function recordWell(pool: pg.Pool, name: string) {
  await pool.query(
    `UPDATE job_runs SET last_ok_at = now()
     WHERE name = $1 AND last_error_at IS NOT NULL AND (last_ok_at IS NULL OR last_ok_at < last_error_at)`,
    [name],
  );
}

/** What a job is doing right now, in its detail, without saying it worked (the AI marker's live view). */
export async function recordLive(pool: pg.Pool, name: string, detail: unknown) {
  await pool.query(
    `INSERT INTO job_runs (name, detail) VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE SET detail = EXCLUDED.detail`,
    [name, jsonFor(detail)],
  );
}

/** Whether a job last worked more than `days` ago, or never has. */
export async function due(pool: pg.Pool, name: string, days: number): Promise<boolean> {
  const { rows } = await pool.query<{ due: boolean }>(
    `SELECT coalesce(max(last_ok_at) < now() - make_interval(days => $2), true) AS due FROM job_runs WHERE name = $1`,
    [name, days],
  );
  return rows[0].due;
}
