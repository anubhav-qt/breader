import type { FeedbackItem } from '@breader/shared/feedback';
import type { ExtensionAdminRow } from '@breader/shared/extensions';
import type { Infra } from '@breader/shared/infra';
import { healthLines } from './health';
import { infraNeeds } from './infraView';
import { countOf } from './sourcesView';
import type { Snapshot } from './types';

/*
 * The small marks on the top bar's parts, so the owner knows where to look: a number where there
 * are things to count (Marker, Feedback, Sources), a dot where something isn't as it should be
 * (Health, Accounts, Infra), and nothing while all is calm.
 */

export type Pane = 'marker' | 'health' | 'accounts' | 'feedback' | 'infra' | 'sources';

export type Mark = { kind: 'count'; n: number } | { kind: 'dot' };

/** What the marks are made from: the pushed snapshot, and the two lists the page asks for. */
export interface MarkFacts {
  snap: Snapshot;
  feedback: FeedbackItem[] | null;
  sources: ExtensionAdminRow[] | null;
  now: number;
}

/** The most a mark shows; more reads as 99+. */
const MOST = 99;

/** Each part's mark, or null for none. */
export function marksOf(facts: MarkFacts): Record<Pane, Mark | null> {
  const { snap } = facts;
  return {
    marker: countMark(bookCount(snap)),
    health: dotMark(healthWrong(snap, facts.now)),
    accounts: dotMark(accountsWrong(snap)),
    feedback: countMark(openFeedback(facts.feedback)),
    infra: dotMark(infraWrong(snap.infra)),
    sources: countMark(toLookAt(facts.sources, snap.status.trackerAsks, snap.status.languageAsks)),
  };
}

/** Books the marker is working on now, and books waiting in its queue. */
export function bookCount(snap: Snapshot): number {
  const m = snap.marker;
  if (!m) return 0;
  return m.working.length + m.queue.length;
}

/**
 * The server or the marker not as it should be: the database down or nearly full, the ThinkPad's
 * copy down or behind, a job failing, Sentry off, the changes feed not read, the marker silent.
 */
export function healthWrong(snap: Snapshot, now: number): boolean {
  const st = snap.status;
  if (!st.supabase) return true;
  if (st.supabase.bytes > 0.8 * st.supabase.freeBytes) return true;
  if (st.copy?.down) return true;
  if (st.copy && st.copy.lag !== null && st.copy.lag > 60) return true;
  if (st.feed && (st.feed.ack === null || st.feed.ack > 600)) return true;
  if (!st.server.sentry) return true;
  for (const j of st.jobs) {
    if (jobFailing(j)) return true;
  }
  let liveAt: string | null = null;
  if (snap.marker) liveAt = snap.marker.at;
  return healthLines(snap.health, liveAt, now).length > 0;
}

/** A job whose last run failed, and that's still meant to run; the marker's own is shown on its card. */
function jobFailing(j: Snapshot['status']['jobs'][number]): boolean {
  if (j.off) return false;
  if (j.name === 'ai-marker') return false;
  if (!j.last_error_at) return false;
  if (!j.last_ok_at) return true;
  return new Date(j.last_error_at) > new Date(j.last_ok_at);
}

/** An AI account with a problem, or Codex, NVIDIA's backup, out of its limits. */
export function accountsWrong(snap: Snapshot): boolean {
  if (snap.marker?.limitedUntil) return true;
  for (const a of snap.accounts ?? []) {
    if (a.problem) return true;
  }
  return false;
}

/** Feedback not marked Done; none while the list hasn't come. */
export function openFeedback(items: FeedbackItem[] | null): number {
  if (!items) return 0;
  return items.filter((f) => !f.done).length;
}

/** A server, the watcher, a store or a read copy down or near its limit. */
export function infraWrong(infra: Infra | null | undefined): boolean {
  if (!infra) return false;
  return infraNeeds(infra).length > 0;
}

/** Readers' sources waiting for a pick, and trackers and languages readers asked for. */
export function toLookAt(sources: ExtensionAdminRow[] | null, trackerAsks: number | null | undefined, languageAsks?: number | null): number {
  const toPick = countOf('pick', sources, null) ?? 0;
  return toPick + (trackerAsks ?? 0) + (languageAsks ?? 0);
}

function countMark(n: number): Mark | null {
  if (n <= 0) return null;
  return { kind: 'count', n };
}

function dotMark(on: boolean): Mark | null {
  if (!on) return null;
  return { kind: 'dot' };
}

/** A count as the mark shows it. */
export function markText(n: number): string {
  if (n > MOST) return `${MOST}+`;
  return String(n);
}

/** What a screen reader hears after the part's name, e.g. ", 3 open". */
export function markSaid(pane: Pane, mark: Mark): string {
  if (mark.kind === 'dot') return ', needs a look';
  const n = mark.n;
  if (pane === 'marker') {
    if (n === 1) return ', 1 book';
    return `, ${n} books`;
  }
  if (pane === 'feedback') return `, ${n} open`;
  return `, ${n} to look at`;
}
