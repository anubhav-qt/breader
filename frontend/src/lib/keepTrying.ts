import { ApiError, OfflineError } from './api';
import { isFailedPiece } from './stale-build';

/*
 * What a reader is waiting for is never theirs to ask for again: it's tried again by itself, as the
 * browser comes back online, and after a wait that grows each time. What's broken or gone would fail
 * the same way again, so that is given up on. A book opened by its address (App.tsx), and what
 * Browse, Sources, Public, Download, Revisit and Check couldn't get go through here.
 */

const FIRST_WAIT_MS = 2_000;
const LONGEST_WAIT_MS = 30_000;

/** What Chrome, Safari and Firefox say when a fetch got no answer. */
const NO_ANSWER = ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.'];

/** Whether what failed like this may come later: nobody answered, or a server had trouble of its own. */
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

/** What went wrong, for a reader who has nothing to do about it: a message's own "Try again" is left out. */
export function whyNot(err: unknown): string {
  if (err instanceof OfflineError) return 'Breader can’t be reached right now.';
  if (!(err instanceof Error)) return 'Breader couldn’t reach it.';
  return err.message.replace(/ Try again\b[^.]*\.$/, '');
}

/** Why something isn't here, and whether it's still being tried. */
export interface Failed {
  message: string;
  trying: boolean;
}

interface Trying {
  /** One try: throws when it didn't come. */
  run: () => Promise<unknown>;
  /** The first try that failed and may work later. */
  onWait: (err: unknown) => void;
  /** It can't come: no more tries. */
  onBroken: (err: unknown) => void;
}

/** Tries until it comes, it's given up on, or the returned stop is called. */
export function keepTrying({ run, onWait, onBroken }: Trying): () => void {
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
      await run();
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

/** The same, with why it isn't here yet told as it stands. */
export function keepAsking(run: () => Promise<unknown>, onFailed: (failed: Failed) => void): () => void {
  return keepTrying({
    run,
    onWait: (err) => onFailed({ message: whyNot(err), trying: true }),
    onBroken: (err) => onFailed({ message: whyNot(err), trying: false }),
  });
}
