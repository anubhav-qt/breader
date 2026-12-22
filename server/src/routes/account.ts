import { randomUUID } from 'node:crypto';
import { and, count, eq, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import { AccountRequest, LIMITS, newLibraryKey, normalizeKey, type Account, type AccountOutcome } from '@breader/shared';
import type { AppEnv, Deps, LibraryRow } from '../context.ts';
import { libraries, libraryItems } from '../db/schema.ts';
import { ApiError, parse, pgCode, readJson } from '../lib/errors.ts';
import { rateLimit } from '../lib/http.ts';
import { libraryInfo } from '../lib/library.ts';
import { moveLibrary } from '../lib/moveLibrary.ts';
import { seal, unseal } from '../lib/seal.ts';
import { hashKey, readSession, startSession } from '../lib/session.ts';

/*
 * Logging in (backend design §4, "The flows"). Better Auth says who the reader is; this turns that
 * into a key session for the account's library, so sync carries on exactly as for a key:
 *
 *   first login, this browser has a key library   the account takes it over (adopted)
 *   first login, no library here                   the account gets a new one (created)
 *   the account has a library, this browser not    open it (opened)
 *   this browser holds another key library         ask (choose), then either move its books into
 *                                                  the account (claimed) or leave them (switched)
 *
 * The account's key is sealed on the server (lib/seal.ts) and handed to every browser the owner
 * logs in to, which keeps it like any key: to reopen the session, and to show in the Key dialog.
 */

export function accountRoutes(deps: Deps) {
  const { db, env, auth } = deps;
  const r = new Hono<AppEnv>();

  // Which ways of logging in this server offers, so the app shows only those.
  r.get('/login-options', (c) => c.json({ google: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) }));

  r.post('/session/account', rateLimit({ name: 'account', max: 30, windowMs: 60_000 }), async (c) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) throw new ApiError(401, 'logged_out', 'You’re not logged in. Log in and try again.');
    const body = parse(AccountRequest, await readJson(c));
    const user = session.user;
    const account: Account = { email: user.email, name: user.name, emailVerified: user.emailVerified };
    const key = body.key ? normalizeKey(body.key) : null;

    const done = (outcome: AccountOutcome, lib: LibraryRow, libKey: string | null) => {
      startSession(c, env, lib.id, lib.keyEpoch);
      return c.json({ outcome, account, library: libraryInfo(lib), key: libKey });
    };

    // The key library this browser is signed in to, if its session is current.
    const s = readSession(c, env);
    let here: LibraryRow | undefined;
    if (s) {
      [here] = await db.select().from(libraries).where(eq(libraries.id, s.libraryId));
      if (here && (here.retiredAt || !here.keyEnabled || here.keyEpoch !== s.epoch)) here = undefined;
    }
    const owned = () => db.select().from(libraries).where(and(eq(libraries.ownerAccountId, user.id), isNull(libraries.retiredAt)));
    let [mine] = await owned();

    if (!mine) {
      // Two tabs logging in at once: the second finds the one-library-per-account index taken.
      const raced = (e: unknown) => { if (pgCode(e) === '23505') return []; throw e; };
      if (here && here.ownerAccountId === null) {
        // Seal the key only if this browser really holds it.
        const sealed = key && here.keyHash?.equals(hashKey(key, env.KEY_PEPPER)) ? seal(key, env.KEY_PEPPER) : null;
        const [lib] = await db
          .update(libraries)
          .set({ ownerAccountId: user.id, keySealed: sealed, quotaBytes: LIMITS.account.quotaBytes, fileBytes: LIMITS.account.fileBytes })
          .where(and(eq(libraries.id, here.id), isNull(libraries.ownerAccountId), isNull(libraries.retiredAt)))
          .returning()
          .catch(raced);
        if (lib) return done('adopted', lib, sealed ? key : null);
      } else {
        const fresh = newLibraryKey();
        const [lib] = await db
          .insert(libraries)
          .values({
            id: randomUUID(),
            keyHash: hashKey(fresh, env.KEY_PEPPER),
            keySealed: seal(fresh, env.KEY_PEPPER),
            ownerAccountId: user.id,
            quotaBytes: LIMITS.account.quotaBytes,
            fileBytes: LIMITS.account.fileBytes,
          })
          .returning()
          .catch(raced);
        if (lib) return done('created', lib, fresh);
      }
      [mine] = await owned();
      if (!mine) throw new ApiError(409, 'try_again', 'Breader couldn’t set up your library just now. Try again.');
    }

    const mineKey = unseal(mine.keySealed, env.KEY_PEPPER);
    if (here?.id === mine.id) return done('same', mine, mineKey);
    // Another account's library (a key someone shared) stays theirs.
    if (!here || here.ownerAccountId !== null) return done('opened', mine, mineKey);

    const [{ n }] = await db
      .select({ n: count() })
      .from(libraryItems)
      .where(and(eq(libraryItems.libraryId, here.id), isNull(libraryItems.removedAt)));
    if (n === 0) return done('opened', mine, mineKey);
    if (body.claim === undefined) return c.json({ outcome: 'choose', account, books: n });
    if (!body.claim) return done('switched', mine, mineKey);

    await moveLibrary(deps.pool, here.id, mine.id, user.id);
    const [merged] = await db.select().from(libraries).where(eq(libraries.id, mine.id));
    return done('claimed', merged, mineKey);
  });

  return r;
}
