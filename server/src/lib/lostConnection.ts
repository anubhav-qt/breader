/*
 * A database connection that dropped, couldn't be made or didn't answer in time. Whatever was doing
 * it tries again by itself (the feed in 10 s, a read copy each minute, the app's next sync), so it's
 * only logged, never sent to Sentry, and a reader's request is answered 503 (lib/errors.ts), which
 * sends the app to the next server. A database down for long shows on the uptime monitor's /ready.
 */

/** What node-postgres and its pool say when a connection is lost, never made or silent. */
const LOST = [
  'Connection terminated',
  'timeout exceeded when trying to connect',
  'timeout expired',
  'Query read timeout',
  'Client has encountered a connection error and is not queryable',
  'Client was closed and is not queryable',
];

/** Postgres's own codes for the same: shutting down, starting up, full, or a broken connection. */
const LOST_CODE = /^(57P0[123]|53300|08...)$/;

/** What a socket's error says when the network lost it. */
const LOST_LINK = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'EHOSTDOWN', 'ENETUNREACH', 'ENETDOWN', 'ENOTFOUND', 'EAI_AGAIN']);

/** Errors of the databases' own sockets. A manga site refusing a connection says the very same words. */
const databaseLinks = new WeakSet<object>();

/** How deep to look through an error's causes. */
const DEPTH = 5;

const codeOf = (err: object) => (err as { code?: unknown }).code;

/** Notes an error of a database connection's socket (db/client.ts), so isLostConnection knows it by. */
export function noteLinkError(err: Error) {
  const code = codeOf(err);
  if (typeof code === 'string' && LOST_LINK.has(code)) databaseLinks.add(err);
}

/** Whether this error, or one of its causes, is a lost database connection. */
export function isLostConnection(err: unknown): boolean {
  let e: unknown = err;
  for (let depth = 0; depth < DEPTH; depth++) {
    if (!(e instanceof Error)) return false;
    if (databaseLinks.has(e)) return true;
    const message = e.message;
    if (LOST.some((words) => message.includes(words))) return true;
    const code = codeOf(e);
    if (typeof code === 'string' && LOST_CODE.test(code)) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}
