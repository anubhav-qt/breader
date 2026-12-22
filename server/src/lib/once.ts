import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Context } from 'hono';
import { OnceId } from '@breader/shared';
import type { AppEnv, Deps } from '../context.ts';
import { doneOnce } from '../db/schema.ts';
import type { Tx } from '../sync/apply.ts';
import { parse } from './errors.ts';
import { seal, unseal } from './seal.ts';

/*
 * The app sends a write again, to the next server, when no answer came in time, though the first
 * server may have done it. A write that mustn't happen twice carries a random id of its own
 * (?once=, frontend lib/api.ts postOnce), the same on each try. Its id, its work and its answer go
 * into the primary in one transaction, so on any server the first try does the work and every
 * later one gets the first's answer. A try that fails keeps nothing: the next one does the work.
 */

/** What an answer is sealed as (lib/seal.ts): one may hold a library's key. */
const ANSWERS = 'answers given once';

/** The id as it's kept: apart for each path, and no way back to the id. */
const markOf = (path: string, id: string) => createHash('sha256').update(`${path} ${id}`).digest('base64url');

/** Does `work` once for the ask's id, and gives its answer each time. With no id, from an older app, it's done each time. */
export async function once<T>(c: Context<AppEnv>, deps: Deps, work: (tx: Tx) => Promise<T>): Promise<T> {
  const { db, env } = deps;
  const id = c.req.query('once');
  if (id === undefined) return db.transaction(work);
  const mark = markOf(c.req.path, parse(OnceId, id));
  return db.transaction(async (tx) => {
    // The same id at the same moment on another server waits here till that one is done or has failed.
    const [mine] = await tx.insert(doneOnce).values({ mark }).onConflictDoNothing().returning({ mark: doneOnce.mark });
    if (!mine) {
      const [had] = await tx.select({ answer: doneOnce.answer }).from(doneOnce).where(eq(doneOnce.mark, mark));
      const answer = unseal(had?.answer ?? null, env.KEY_PEPPER, ANSWERS);
      if (answer === null) throw new Error('an answer given once can’t be read back');
      return JSON.parse(answer) as T;
    }
    const answer = await work(tx);
    await tx.update(doneOnce).set({ answer: seal(JSON.stringify(answer), env.KEY_PEPPER, ANSWERS) }).where(eq(doneOnce.mark, mark));
    return answer;
  });
}
