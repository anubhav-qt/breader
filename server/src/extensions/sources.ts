import { and, eq, isNotNull, ne, or } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { extensions } from '../db/schema.ts';
import { log } from '../log.ts';

/*
 * Which of Suwayomi's sources a reader's search asks (manga/suwayomi.ts places): the core, and the
 * reader's own extensions that are approved. One that's for readers is never asked for a reader who
 * didn't add it, nor by the walk, the prefetch or the warm-up. On Azure too, whose Suwayomi has the
 * core and what libraries added, and keeps one after home took it off.
 *
 * For readers: any not core that went through a reader's ask (any state but new) or was installed
 * for them. One still new that's on a Suwayomi was put there by a person, as the core is.
 */

export interface ReaderSources {
  /** Extensions for readers: asked only for a reader who added them. */
  readerOnly: Set<string>;
  /** Approved extensions: the only ones a reader's list may add. */
  approved: Set<string>;
  /** Of the approved, those marked 18+: asked only with 18+ on. */
  adult: Set<string>;
}

/** How long what's read is kept: a new approval or install shows within a minute. */
const KEPT_MS = 60_000;

/** Reads them from the database. */
async function read(db: Db): Promise<ReaderSources> {
  const forReaders = await db
    .select({ pkg: extensions.pkg })
    .from(extensions)
    .where(and(eq(extensions.core, false), or(ne(extensions.state, 'new'), isNotNull(extensions.installedAt))));
  const approved = await db.select({ pkg: extensions.pkg, adult: extensions.adult }).from(extensions).where(eq(extensions.state, 'approved'));
  const adult = new Set<string>();
  for (const row of approved) {
    if (row.adult) adult.add(row.pkg);
  }
  return {
    readerOnly: new Set(forReaders.map((r) => r.pkg)),
    approved: new Set(approved.map((r) => r.pkg)),
    adult,
  };
}

/**
 * Reads them, kept a minute. When the database can't be read, the last read stands, however old,
 * so a reader's sources never leak to others for want of it; with none read yet, that fails.
 */
export function readerSources(db: Db): () => Promise<ReaderSources> {
  let kept: { at: number; value: ReaderSources } | null = null;
  let reading: Promise<ReaderSources> | null = null;

  async function readKept(): Promise<ReaderSources> {
    try {
      const value = await read(db);
      kept = { at: Date.now(), value };
      return value;
    } catch (err) {
      if (!kept) throw err;
      log.warn({ err }, 'readers’ sources couldn’t be read, so the last read stands');
      return kept.value;
    }
  }

  return async () => {
    if (kept && Date.now() - kept.at < KEPT_MS) return kept.value;
    if (!reading) {
      reading = readKept().finally(() => {
        reading = null;
      });
    }
    return reading;
  };
}

/** Which extensions a search may ask (manga/suwayomi.ts places). */
export interface SourceGate {
  /** Asked only when in own. */
  readerOnly: Set<string>;
  /** The reader's own: asked for them. */
  own: Set<string>;
}

/**
 * Of the extensions a reader sends, those a search may ask: the approved ones, and of those the
 * 18+ ones only with 18+ on.
 */
export function readersOwn(sent: string[] | undefined, sources: ReaderSources, adult: boolean): Set<string> {
  const out = new Set<string>();
  for (const pkg of sent ?? []) {
    if (!sources.approved.has(pkg)) continue;
    if (sources.adult.has(pkg) && !adult) continue;
    out.add(pkg);
  }
  return out;
}

/** What a search may ask: the core, and of the rest only the reader's own. */
export function gateOf(sources: ReaderSources, sent: string[] | undefined, adult: boolean): SourceGate {
  return { readerOnly: sources.readerOnly, own: readersOwn(sent, sources, adult) };
}

/** What may be asked with no reader: the core alone (the walk, the prefetch, the warm-up). */
export function coreOnly(sources: ReaderSources): SourceGate {
  return { readerOnly: sources.readerOnly, own: new Set() };
}
