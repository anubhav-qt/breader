import { describe, expect, it } from 'vitest';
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
