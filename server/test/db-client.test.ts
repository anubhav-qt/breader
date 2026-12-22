import { describe, expect, it } from 'vitest';
import { makePool } from '../src/db/client.ts';
import { primary } from './helpers.ts';

describe('a database connection in use', () => {
  it('fails its query when the server ends it, and the process carries on', async () => {
    const url = (primary.pool.options as { connectionString: string }).connectionString;
    const pool = makePool(url, { name: 'lost-test', max: 1 });
    const client = await pool.connect();
    const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const working = client.query('SELECT pg_sleep(5)');
    // Waited on before the server ends it: under load it may fail before the end is answered.
    const failed = expect(working).rejects.toThrow();
    await primary.pool.query('SELECT pg_terminate_backend($1)', [rows[0].pid]);
    await failed;
    // An 'error' with no listener would have crashed the process (and failed this run) by now.
    await new Promise((done) => setTimeout(done, 200));
    client.release(true);
    const again = await pool.query<{ n: number }>('SELECT 1 AS n');
    expect(again.rows).toEqual([{ n: 1 }]);
    await pool.end();
  });
});

describe('the tables', () => {
  it('are each closed to anyone but the server, as Supabase’s Data API would open them', async () => {
    const { rows } = await primary.pool.query<{ relname: string }>(
      `SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND NOT relrowsecurity ORDER BY relname`,
    );
    expect(rows.map((r) => r.relname)).toEqual([]);
  });
});
