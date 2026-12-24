import { sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { AskFeedbackReplies, FEEDBACK_BYTES, SendFeedback, type FeedbackRepliesAnswer, type FeedbackReply } from '@breader/shared';
import type { AppEnv, Deps } from '../context.ts';
import { feedback } from '../db/schema.ts';
import { parse, readJson } from '../lib/errors.ts';
import { keepPictures, picturesAway } from '../lib/feedbackPictures.ts';
import { atMost, fewBigAtOnce, rateLimit } from '../lib/http.ts';
import { sessionLibrary } from '../lib/library.ts';
import { once } from '../lib/once.ts';

/*
 * A reader asking for a feature or reporting a bug (shared/src/feedback.ts). Anyone may send
 * it, signed in or not; the library they have open goes with it, so the admin page can tell two
 * readers apart, and the browser's own random sender id, so one with no library hears back too.
 * Read and marked done on the admin page (routes/admin.ts). Its pictures are kept before its row is
 * written, so a row never names one that isn't there (lib/feedbackPictures.ts).
 *
 * The library or browser that sent it then asks, as Breader opens, what it should be told: that something is
 * being worked on (a toast), or that it's done and what it became (a dialog). Each is told once:
 * asking marks it told, so another device or a reload never shows it again.
 */

/** Asks with pictures in memory at once: each is up to FEEDBACK_BYTES, twice over as it's read, and some servers have 512 MB. */
const BIG_AT_ONCE = 2;

export function feedbackRoutes(deps: Deps) {
  const r = new Hono<AppEnv>();
  // In this order, so an ask over a limit is turned away before any of it is read.
  const limits = [
    rateLimit({ name: 'feedback', max: 10, windowMs: 10 * 60_000 }),
    fewBigAtOnce(BIG_AT_ONCE, picturesAway),
    atMost(FEEDBACK_BYTES, 'The pictures are too large together. Send fewer at once.'),
  ] as const;

  r.post('/feedback', ...limits, async (c) => {
    const sent = parse(SendFeedback, await readJson(c));
    const lib = await sessionLibrary(c, deps);
    const pictures = await keepPictures(deps.storage, sent.pictures ?? []);
    const done = await once(c, deps, async (tx) => {
      await tx.insert(feedback).values({
        kind: sent.kind,
        body: sent.body,
        libraryId: lib?.id ?? null,
        sender: sent.sender ?? null,
        release: sent.release ?? null,
        picks: sent.picks ?? null,
        pictures,
      });
      return { ok: true };
    });
    return c.json(done, 201);
  });

  r.post('/feedback/replies', rateLimit({ name: 'feedback-replies', max: 30, windowMs: 10 * 60_000 }), async (c) => {
    const { sender } = parse(AskFeedbackReplies, await readJson(c));
    const lib = await sessionLibrary(c, deps);
    if (!lib && !sender) return c.json<FeedbackRepliesAnswer>({ replies: [] });
    const libraryId = lib?.id ?? null;
    const from = sql`(library_id = ${libraryId} OR sender = ${sender ?? null})`;
    // Asking marks them told, so an answer lost on the way is given again to the same ask.
    const answer = await once(c, deps, async (tx) => {
      // Done comes with its line. Working is told only while it isn't done yet: done says more.
      const { rows } = await tx.execute<{ id: string; kind: 'working' | 'done'; reply: string | null }>(sql`
       WITH done AS (
         UPDATE feedback SET told_done_at = now()
         WHERE ${from} AND done_at IS NOT NULL AND reply IS NOT NULL AND told_done_at IS NULL
         RETURNING id, reply
       ), working AS (
         UPDATE feedback SET told_working_at = now()
         WHERE ${from} AND working_at IS NOT NULL AND done_at IS NULL AND told_working_at IS NULL
         RETURNING id
       )
       SELECT id, 'done' AS kind, reply FROM done
       UNION ALL
       SELECT id, 'working' AS kind, NULL AS reply FROM working
       ORDER BY id`);
      const replies: FeedbackReply[] = rows.map((f) => {
        if (f.kind === 'done') return { id: Number(f.id), kind: 'done', reply: f.reply ?? '' };
        return { id: Number(f.id), kind: 'working' };
      });
      return { replies };
    });
    return c.json<FeedbackRepliesAnswer>(answer);
  });

  return r;
}
