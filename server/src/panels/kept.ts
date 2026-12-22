import type pg from 'pg';
import type { PagePanels } from '@breader/shared';
import { log } from '../log.ts';

/*
 * Manga pages' panels kept for every reader (page_panels), so a page whose panels anyone has had is
 * a lookup for everyone after, with no seat and no model: found on the laptop for a reader with a
 * seat, or found on a reader's own device and sent. A device's are kept once another library's
 * device sends the same, as two devices agreeing is the same model having read the same page, while
 * one alone could say anything; the owner's are kept at once. Until then they wait in
 * page_panel_offers. Anyone can make two libraries, so the two count only when each is some days old
 * and they're on different networks (lib/network.ts), of one kind: a home often has one of each.
 *
 * Readers asking for the same page at once share one lookup, and one run of the model, whose
 * answer is kept for them all. The last few thousand pages are kept in memory too.
 */

/** Who vouches for a page's panels. */
export type By = 'server' | 'owner' | 'agreed';
type Data = Omit<PagePanels, 'round'>;

/** Who sent a page's panels: their library, whether it's the owner's, and their network's mark (null: not known). */
export interface Sender {
  libraryId: string;
  owner: boolean;
  network: string | null;
}

export interface Kept {
  /**
   * Page n of a chapter's panels, kept by anyone; null where nobody's are yet. `from`: where to
   * read them, a read copy (db/reads.ts); Mumbai by default.
   */
  get(chapter: string, n: number, from?: pg.Pool): Promise<PagePanels | null>;
  /** A chapter's kept pages' panels, by page, read from `from` as get(). */
  chapter(chapter: string, from?: pg.Pool): Promise<Record<number, PagePanels>>;
  /**
   * The page's panels: kept already from `round` or later, or else found by `find` and kept, once
   * however many readers ask at once.
   */
  find(chapter: string, n: number, round: number, find: () => Promise<PagePanels>): Promise<PagePanels>;
  /** A device's panels for the page, and who sent them; true once they're kept. */
  offer(chapter: string, n: number, from: Sender, p: PagePanels): Promise<boolean>;
}

/** Pages kept in memory, a few hundred bytes each. */
const MEMO = 5000;
/** How alike two devices' panels must be: every one's box overlapping its match by this much. */
const AGREE = 0.9;

/** How old a library is before its device's word on a page's panels counts. */
export const GROWN_DAYS = 3;

/** Whole pixels and three places of sureness: as good as found, and half the size. */
function dataOf(p: PagePanels): Data {
  return {
    w: p.w,
    h: p.h,
    panels: p.panels.map((q) => q.map(([x, y]) => [Math.round(x), Math.round(y)] as [number, number])),
    sure: p.sure.map((s) => Math.round(s * 1000) / 1000),
  };
}

/** A panel's box as shares of its page, so either size of a page compares with the other. */
function boxOf(q: Array<[number, number]>, w: number, h: number) {
  const xs = q.map((c) => c[0] / w);
  const ys = q.map((c) => c[1] / h);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function overlap(a: number[], b: number[]) {
  const w = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const h = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const both = w * h;
  const either = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - both;
  return either > 0 ? both / either : 0;
}

/** Two findings of a page say the same: as many panels, in the same order, each where the other's is. */
export function alike(a: Data, b: Data): boolean {
  return a.panels.length === b.panels.length && a.panels.every((q, i) => overlap(boxOf(q, a.w, a.h), boxOf(b.panels[i], b.w, b.h)) >= AGREE);
}

/**
 * Moves pages' panels from rounds before `round` into page_panels_archive, so readers get only the
 * new round's, found again as they're read. Run as the API starts, before it keeps any in memory.
 * Says how many it moved.
 */
export async function archiveOlder(db: pg.Pool | pg.PoolClient, round: number): Promise<number> {
  const r = await db.query(
    `WITH moved AS (DELETE FROM page_panels WHERE round < $1 RETURNING chapter, n, round, data, by, at)
     INSERT INTO page_panels_archive (chapter, n, round, data, by, at)
     SELECT chapter, n, round, data, by, at FROM moved
     ON CONFLICT DO NOTHING`,
    [round],
  );
  return r.rowCount ?? 0;
}

export function makeKept(pool: pg.Pool): Kept {
  const memo = new Map<string, PagePanels>();
  const looking = new Map<string, Promise<PagePanels | null>>();
  const finding = new Map<string, Promise<PagePanels>>();
  const keyOf = (chapter: string, n: number) => `${chapter}:${n}`;

  function remember(key: string, p: PagePanels) {
    memo.delete(key);
    memo.set(key, p);
    if (memo.size > MEMO) memo.delete(memo.keys().next().value!);
  }

  /** Shared by whoever asks for the same page while it's going. */
  function once<T>(going: Map<string, Promise<T>>, key: string, fn: () => Promise<T>): Promise<T> {
    let p = going.get(key);
    if (p) return p;
    p = fn();
    going.set(key, p);
    const done = () => going.delete(key);
    p.then(done, done);
    return p;
  }

  function get(chapter: string, n: number, from: pg.Pool = pool): Promise<PagePanels | null> {
    const key = keyOf(chapter, n);
    const had = memo.get(key);
    if (had) {
      remember(key, had);
      return Promise.resolve(had);
    }
    return once(looking, key, async () => {
      const { rows } = await from.query<{ round: number; data: Data }>('SELECT round, data FROM page_panels WHERE chapter = $1 AND n = $2', [chapter, n]);
      if (!rows[0]) return null;
      const p = { round: rows[0].round, ...rows[0].data };
      remember(key, p);
      return p;
    });
  }

  /** Keeps the page's panels for everyone, unless they're kept from this round or a later one already. */
  async function save(chapter: string, n: number, p: PagePanels, by: By) {
    const r = await pool.query(
      `INSERT INTO page_panels (chapter, n, round, data, by) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (chapter, n) DO UPDATE SET round = EXCLUDED.round, data = EXCLUDED.data, by = EXCLUDED.by, at = now()
       WHERE page_panels.round < EXCLUDED.round`,
      [chapter, n, p.round, JSON.stringify(dataOf(p)), by],
    );
    if (r.rowCount) remember(keyOf(chapter, n), { round: p.round, ...dataOf(p) });
  }

  return {
    get,
    async chapter(chapter, from = pool) {
      const { rows } = await from.query<{ n: number; round: number; data: Data }>('SELECT n, round, data FROM page_panels WHERE chapter = $1', [chapter]);
      return Object.fromEntries(rows.map((r) => [r.n, { round: r.round, ...r.data }]));
    },
    find(chapter, n, round, find) {
      return once(finding, keyOf(chapter, n), async () => {
        const had = await get(chapter, n);
        if (had && had.round >= round) return had;
        const found = await find();
        // The reader has them whether or not they could be kept just now.
        remember(keyOf(chapter, n), { ...found, ...dataOf(found) });
        await save(chapter, n, found, 'server').catch((err: unknown) => log.warn({ err, chapter, n }, 'couldn’t keep a page’s panels'));
        return found;
      });
    },
    async offer(chapter, n, { libraryId, owner, network }, p) {
      const had = await get(chapter, n);
      if (had && had.round >= p.round) return true;
      if (owner) {
        await save(chapter, n, p, 'owner');
        return true;
      }
      const data = dataOf(p);
      await pool.query(
        `INSERT INTO page_panel_offers (chapter, n, library_id, round, data, network) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (chapter, n, library_id) DO UPDATE SET round = EXCLUDED.round, data = EXCLUDED.data, network = EXCLUDED.network, at = now()`,
        [chapter, n, libraryId, p.round, JSON.stringify(data), network],
      );
      const { rows } = await pool.query<{ data: Data }>(
        `SELECT o.data FROM page_panel_offers o
           JOIN libraries other ON other.id = o.library_id
           JOIN libraries mine ON mine.id = $4
          WHERE o.chapter = $1 AND o.n = $2 AND o.round = $3 AND o.library_id <> mine.id
            AND o.network <> $5 AND left(o.network, 2) = left($5, 2)
            AND greatest(other.created_at, mine.created_at) < now() - make_interval(days => $6)`,
        [chapter, n, p.round, libraryId, network, GROWN_DAYS],
      );
      if (!rows.some((r) => alike(r.data, data))) return false;
      await save(chapter, n, p, 'agreed');
      await pool.query('DELETE FROM page_panel_offers WHERE chapter = $1 AND n = $2 AND round <= $3', [chapter, n, p.round]);
      return true;
    },
  };
}
