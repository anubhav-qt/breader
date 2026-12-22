import { ApiError, OfflineError } from '../lib/api';
import { isFailedPiece } from '../lib/stale-build';

/*
 * A book opened by its address (a link, a reload) has no library to stay in while it can't load, so
 * it's tried again by itself: as the browser comes back online, and after a wait that grows each
 * time. A book that's broken or gone would fail the same way again, so that one is given up on.
 */

const FIRST_WAIT_MS = 2_000;
const LONGEST_WAIT_MS = 30_000;

/** What Chrome, Safari and Firefox say when a fetch got no answer. */
const NO_ANSWER = ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.'];

/** Whether a book that failed like this may open later: nobody answered, or a server had trouble of its own. */
export function canComeBack(err: unknown): boolean {
  if (err instanceof OfflineError) return true;
  if (err instanceof ApiError) return err.status >= 500 || err.status === 429;
  if (isFailedPiece(err)) return true;
  return err instanceof TypeError && NO_ANSWER.includes(err.message);
}

/** How long to wait after this many tries have failed. */
export function waitAfter(failed: number): number {
  return Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** (failed - 1));
}

interface Opening {
  /** One try: throws when it couldn't open. */
  open: () => Promise<unknown>;
  /** The first try that failed and may work later. */
  onWait: (err: unknown) => void;
  /** The book can't open: no more tries. */
  onBroken: (err: unknown) => void;
}

/** Opens a book, trying again until it's open, it's given up on, or the returned stop is called. */
export function keepOpening({ open, onWait, onBroken }: Opening): () => void {
  let stopped = false;
  let trying = false;
  let told = false;
  let failed = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener('online', onOnline);
  };

  const attempt = async () => {
    clearTimeout(timer);
    trying = true;
    try {
      await open();
      stop();
    } catch (err) {
      if (stopped) return;
      if (!canComeBack(err)) {
        stop();
        onBroken(err);
        return;
      }
      failed += 1;
      timer = setTimeout(attempt, waitAfter(failed));
      if (!told) onWait(err);
      told = true;
    } finally {
      trying = false;
    }
  };

  const onOnline = () => {
    if (trying) return;
    failed = 0;
    void attempt();
  };

  window.addEventListener('online', onOnline);
  void attempt();
  return stop;
}
