import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';
import { log } from '../log.ts';
import { parseClean } from './cleanText.ts';
import { isLostConnection } from './lostConnection.ts';
import { report } from './report.ts';

/** What an answer says when this server can't reach its database: the app asks another server (frontend lib/api.ts). */
export const DATABASE_AWAY = 'database_away';

/** An error the reader can act on. The message is shown in the app as written. */
export class ApiError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: string;
  constructor(status: ContentfulStatusCode, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const signedOut = () =>
  new ApiError(401, 'signed_out', 'This browser isn’t signed in to a library. Open it again with your key.');

/** The session is on another library than the one this browser holds (protocol.ts, PushRequest). */
export const otherLibrary = () =>
  new ApiError(409, 'other_library', 'This browser is signed in to another library. Open yours again with its key, or log in.');

/** Validates a request body or query, turning zod's issues into one readable 400. */
export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  const first = r.error.issues[0];
  const where = first?.path.length ? ` (${first.path.join('.')})` : '';
  throw new ApiError(400, 'bad_request', `${first?.message ?? 'Invalid request'}${where}`);
}

/** A request's JSON body, its text safe for Postgres (lib/cleanText.ts). */
export async function readJson(c: Context): Promise<unknown> {
  try {
    return parseClean(await c.req.text());
  } catch {
    throw new ApiError(400, 'bad_json', 'The request body isn’t valid JSON.');
  }
}

/**
 * An error is never kept, by the browser or by Cloudflare: the next ask may well work. Set on the
 * answer being made, not passed with the error's own, because Hono lays what a route set before it
 * failed (its Cache-Control, say) over the error's.
 */
export function neverKept(c: Context) {
  c.header('Cache-Control', 'no-store');
}

export function onError(err: Error, c: Context) {
  neverKept(c);
  if (err instanceof ApiError) return c.json({ code: err.code, message: err.message }, err.status);
  // The app asks the next server, which may still reach the database.
  if (isLostConnection(err)) {
    log.warn({ err, path: c.req.path, method: c.req.method }, 'the database didn’t answer a request');
    return c.json({ code: DATABASE_AWAY, message: 'Breader’s library can’t be reached just now.' }, 503);
  }
  log.error({ err, path: c.req.path, method: c.req.method }, 'request failed');
  report(err, { method: c.req.method, path: c.req.routePath });
  return c.json({ code: 'server_error', message: 'Something went wrong on the server. Try again in a moment.' }, 500);
}

/** The Postgres error code behind an error, if any (drizzle wraps driver errors in `cause`). */
export function pgCode(e: unknown): string | undefined {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.cause?.code ?? err?.code;
}
