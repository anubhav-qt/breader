/*
 * Errors that aren't the app's and nobody can fix, so they're never sent to Sentry:
 * - Outlook's link checker opens the app in its own browser and throws this from its own code.
 * - Safari's words for a fetch that couldn't reach the server, with no stack to say whose it was.
 */

const OUTLOOK_CHECKER = /^Object Not Found Matching Id:\d+, MethodName:\w+, ParamCount:\d+$/;
const SAFARI_NO_ANSWER = 'Load failed';

function messageOf(err: unknown): string | null {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  return null;
}

/** Whether this error is one that isn't worth sending. */
export function isNoise(err: unknown): boolean {
  const message = messageOf(err);
  if (message === null) return false;
  if (OUTLOOK_CHECKER.test(message)) return true;
  if (err instanceof TypeError && message === SAFARI_NO_ANSWER) return true;
  return false;
}
