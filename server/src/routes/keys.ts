import { eq } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { KeysSave, type KeysAnswer, type KeysKept } from '@breader/shared';
import type { AppEnv, Deps } from '../context.ts';
import { accountKeys } from '../db/schema.ts';
import { ApiError, parse, readJson } from '../lib/errors.ts';

/*
 * A logged-in reader's keyboard shortcuts, kept for the account (frontend features/keys/account.ts).
 * A device that logs in takes the account's, or gives the account its own when it has none yet.
 */
export function keysRoutes(deps: Deps) {
  const { db, auth } = deps;
  const r = new Hono<AppEnv>();

  /** The logged-in reader's id, or a 401. */
  const userOf = async (c: Context<AppEnv>) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) throw new ApiError(401, 'logged_out', 'You’re not logged in. Log in and try again.');
    return session.user.id;
  };

  r.get('/account/keys', async (c) => {
    const userId = await userOf(c);
    const read = c.var.read?.db ?? db;
    const [row] = await read.select({ keys: accountKeys.keys }).from(accountKeys).where(eq(accountKeys.userId, userId));
    let keys: KeysKept | null = null;
    if (row) keys = row.keys as KeysKept;
    return c.json<KeysAnswer>({ keys });
  });

  r.post('/account/keys', async (c) => {
    const userId = await userOf(c);
    const { keys } = parse(KeysSave, await readJson(c));
    await db
      .insert(accountKeys)
      .values({ userId, keys })
      .onConflictDoUpdate({ target: accountKeys.userId, set: { keys, updatedAt: new Date() } });
    return c.json<KeysAnswer>({ keys });
  });

  return r;
}
