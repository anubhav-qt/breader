import type pg from 'pg';
import { z } from 'zod';
import { MARKER_TASKS, type AiWork } from '@breader/shared';
import { log } from '../log.ts';
import { keptFor, within } from './within.ts';

/*
 * What the AI marker is doing to a book this minute, for the readers who let it read theirs. The
 * marker keeps its live view in job_runs (Live, ai/tools/marker.ts), titles, logs, queue and all:
 * only each book's task, step and count of parts are taken from it, in the query itself.
 *
 * job_runs is in Mumbai alone, and every reader waiting for a book asks every few seconds, so this
 * process asks Mumbai once every ASK_EVERY at most, for every book being worked on, and answers all
 * its readers from that. The marker may be older or newer than this server: what doesn't fit is
 * left out. Nothing here ever fails a reader: when Mumbai can't say, what it last said stands.
 */

/** How long what the marker is doing is gone by. */
const ASK_EVERY = 3000;
/** How long a reader waits to hear it. */
const ASK_WAIT = 2000;
/** The marker says how it is every minute at least (LIVE_ANYWAY_S), so silent this long, it's stopped. */
const SILENT_AFTER = 3 * 60_000;

/** A book being worked on, by its file's SHA-256. */
const Work = z.object({
  id: z.string(),
  task: z.enum(MARKER_TASKS),
  step: z.string(),
  // An older marker may not say.
  skipped: z.array(z.string()).catch([]),
  parts: z.number(),
  of: z.number(),
});

/** What the marker last said: when, and each book it's on. */
interface Said {
  at: number;
  working: Array<z.infer<typeof Work>>;
}

// The parts are counted here: a long book has hundreds. "silent": one that isn't a list counts none.
const ASK = `
  SELECT job.detail->>'at' AS at,
         (SELECT jsonb_agg(jsonb_build_object(
            'id', w->'id', 'task', w->'task', 'step', w->'step', 'skipped', w->'skipped',
            'parts', jsonb_array_length(jsonb_path_query_array(w, 'strict $.parts[*] ? (@ == "done" || @ == "backup")', silent => true)),
            'of', jsonb_array_length(jsonb_path_query_array(w, 'strict $.parts[*]', silent => true))))
            FROM jsonb_path_query(job.detail, 'strict $.working[*]', silent => true) w) AS working
    FROM job_runs job WHERE job.name = 'ai-marker'`;

async function ask(pool: pg.Pool): Promise<Said> {
  const { rows: [row] } = await pool.query<{ at: string | null; working: unknown[] | null }>(ASK);
  const working: Said['working'] = [];
  for (const entry of row?.working ?? []) {
    const work = Work.safeParse(entry);
    if (work.success) working.push(work.data);
  }
  return { at: Date.parse(row?.at ?? ''), working };
}

/** Says what the marker is doing to a book's file, by its SHA-256: one entry a task, none while it waits its turn. */
export function makeAiNow(pool: pg.Pool): (sha256: string) => Promise<AiWork[]> {
  let last: Said = { at: 0, working: [] };

  const said = keptFor(ASK_EVERY, async () => {
    try {
      last = await within(ask(pool), ASK_WAIT);
    } catch (err) {
      log.warn({ err }, 'couldn’t ask what the AI marker is doing');
    }
    return last;
  });

  return async (sha256) => {
    const { at, working } = await said();
    const speaking = Date.now() - at < SILENT_AFTER;
    // A time that can't be read is never within it.
    if (!speaking) return [];
    return working.filter((w) => w.id === sha256).map(({ task, step, skipped, parts, of }) => ({ task, step, skipped, parts, of }));
  };
}
