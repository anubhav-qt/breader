import { describe, expect, it } from 'vitest';
import { makePool } from '../src/db/client.ts';
import { isLostConnection } from '../src/lib/lostConnection.ts';

// The words are node-postgres' own, as Sentry got them from the feed and the API.
describe('isLostConnection', () => {
  it('knows a connection that dropped', () => {
    expect(isLostConnection(new Error('Connection terminated unexpectedly'))).toBe(true);
  });

  it('knows a connection that timed out while in use', () => {
    expect(isLostConnection(new Error('Connection terminated due to connection timeout'))).toBe(true);
  });

  it('knows a pool that could not connect in time', () => {
    expect(isLostConnection(new Error('timeout exceeded when trying to connect'))).toBe(true);
  });

  it('looks through causes, as drizzle wraps the driver’s error', () => {
    const driver = new Error('timeout exceeded when trying to connect');
    const wrapped = new Error('Failed query: select "rev" from "libraries"', { cause: driver });
    expect(isLostConnection(wrapped)).toBe(true);
  });

  it('keeps every other error', () => {
    expect(isLostConnection(new Error('canceling statement due to statement timeout'))).toBe(false);
    expect(isLostConnection(new Error('duplicate key value violates unique constraint'))).toBe(false);
    expect(isLostConnection(new TypeError('x is undefined'))).toBe(false);
  });

  it('keeps what isn’t an error', () => {
    expect(isLostConnection('Connection terminated unexpectedly')).toBe(false);
    expect(isLostConnection(null)).toBe(false);
    expect(isLostConnection(undefined)).toBe(false);
  });

  it('stops looking after a few causes', () => {
    let e = new Error('timeout exceeded when trying to connect');
    for (let i = 0; i < 6; i++) e = new Error(`wrapper ${i}`, { cause: e });
    expect(isLostConnection(e)).toBe(false);
  });
});

describe('what the database and its socket say', () => {
  const withCode = (code: string) => Object.assign(new Error('something'), { code });

  it('knows Postgres shutting down, starting, full or cut off', () => {
    for (const code of ['57P01', '57P02', '57P03', '53300', '08006', '08P01']) expect(isLostConnection(withCode(code))).toBe(true);
    for (const code of ['57014', '23505', '40001']) expect(isLostConnection(withCode(code))).toBe(false);
  });

  it('knows a database that refuses from a site that does', async () => {
    const pool = makePool('postgres://x:x@127.0.0.1:1/x', { name: 'nowhere', max: 1 });
    const err = await pool.query('SELECT 1').catch((e: unknown) => e);
    await pool.end();
    expect((err as { code?: string }).code).toBe('ECONNREFUSED');
    expect(isLostConnection(err)).toBe(true);
    expect(isLostConnection(withCode('ECONNREFUSED'))).toBe(false);
  });
});
