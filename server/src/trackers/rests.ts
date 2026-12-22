/*
 * Asks of a site that failed for one series (an odd answer, an error only it gets), each rested
 * longer every time it fails. A run has few lookups to give and stops at a site that's away
 * (run.ts), so a few series that never can be asked about would otherwise be first at every run and
 * keep the rest from their turn. Kept in memory: a restart tries each again.
 */

const MINUTE_MS = 60_000;
/** How long an ask rests after it first fails; twice as long each time after. */
const FIRST_REST_MS = 2 * MINUTE_MS;
const LONGEST_REST_MS = 60 * MINUTE_MS;
/** Failures in a row before Sync now is done without it. */
const TRIES = 3;

interface Rest {
  /** Failures in a row. */
  times: number;
  /** The last failure. */
  at: number;
  until: number;
}

export class Rests {
  private readonly held = new Map<string, Rest>();

  /** Whether this ask is left alone for now. One that failed before `asked` (Sync now, in ms) is tried again at once. */
  resting(key: string, now: number, asked: number | null = null): boolean {
    const rest = this.held.get(key);
    if (!rest) return false;
    if (asked !== null && asked > rest.at) return false;
    return now < rest.until;
  }

  /** Whether Sync now, asked at `asked` (ms), is done without this ask: it has failed a few times in a row, and since then too. */
  givenUp(key: string, asked: number | null): boolean {
    const rest = this.held.get(key);
    if (!rest || rest.times < TRIES) return false;
    return asked === null || rest.at >= asked;
  }

  failed(key: string, now: number): void {
    const times = (this.held.get(key)?.times ?? 0) + 1;
    const rest = Math.min(LONGEST_REST_MS, FIRST_REST_MS * 2 ** (times - 1));
    this.held.set(key, { times, at: now, until: now + rest });
  }

  /** It was answered, whatever the answer. */
  answered(key: string): void {
    this.held.delete(key);
  }
}
