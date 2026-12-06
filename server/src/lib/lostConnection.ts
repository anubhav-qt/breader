/*
 * A database connection that dropped or couldn't be made in time. Whatever was doing it tries
 * again by itself (the feed in 10 s, a read copy each minute, the app's next sync), so it's only
 * logged, never sent to Sentry. A database down for long shows on the uptime monitor's /health.
 */

/** What node-postgres and its pool say when a connection is lost or never made. */
const LOST = [
  'Connection terminated unexpectedly',
  'Connection terminated due to connection timeout',
  'timeout exceeded when trying to connect',
];

/** How deep to look through an error's causes. */
const DEPTH = 5;

/** Whether this error, or one of its causes, is a lost database connection. */
export function isLostConnection(err: unknown): boolean {
  let e: unknown = err;
  for (let depth = 0; depth < DEPTH; depth++) {
    if (!(e instanceof Error)) return false;
    const message = e.message;
    if (LOST.some((words) => message.includes(words))) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}
