import type { KeysAnswer } from '@breader/shared/keys';
import { api } from '../../lib/api';
import { readLocal, writeLocal } from '../../lib/store';
import { keptAs, keptNow, othersOf, takeKept, watchBindings } from './bindings';

/*
 * A logged-in reader's keyboard shortcuts follow their account (server routes/keys.ts), never a
 * library, whose key can be shared. Logged out, they stay on this device only (bindings.ts).
 *
 *   logging in, the account has some    they take this device's place
 *   logging in, the account has none    this device's go up, if it changed any
 *   a change while logged in            goes up at once; offline, when the app is back
 *
 * A change not sent yet is marked on the device with its account, so a reload sends it instead of
 * taking the account's older ones, and another account never gets it.
 * The account's keys for actions this build doesn't have (saved by a newer app) go back up as they
 * came with each change, so an older app never wipes them.
 */

const UNSENT = 'breader.keys.unsent.v1';
const OTHERS = 'breader.keys.others.v1';
/** Asked again when the app comes back into view, at most this often. */
const ASK_EVERY = 60_000;

interface Others {
  for: string;
  keys: Record<string, string[]>;
}

/** The logged-in account's email; null while logged out. */
let who: string | null = null;
/** The account's shortcuts as this tab last knew them, as JSON in keptNow's order. */
let known: string | null = null;
let sending = false;
let sendAgain = false;
let askedAt = 0;

const json = (kept: unknown) => JSON.stringify(kept);

/** Whether this account has a change on this device not sent yet. */
function unsentFor(account: string | null) {
  if (account === null) return false;
  return readLocal<unknown>(UNSENT, null) === account;
}

/** The account's keys for actions this build doesn't have, as last heard. */
function othersFor(account: string): Record<string, string[]> {
  const kept = readLocal<Others | null>(OTHERS, null);
  if (!kept || kept.for !== account) return {};
  return kept.keys;
}

/** Sends this device's shortcuts to the account; one at a time, the latest last. */
async function send() {
  if (who === null) return;
  if (sending) {
    sendAgain = true;
    return;
  }
  const to = who;
  sending = true;
  try {
    const kept = keptNow();
    await api.post<KeysAnswer>('/v1/account/keys', { keys: { ...othersFor(to), ...kept } });
    if (who === to) {
      known = json(kept);
      if (json(keptNow()) === known) writeLocal(UNSENT, null);
    }
  } catch {
    // Offline or logged out: sent when the app is back (watchers below).
  } finally {
    sending = false;
  }
  if (sendAgain) {
    sendAgain = false;
    await send();
  }
}

/** Takes the account's shortcuts, or gives it this device's when it has none. */
async function ask() {
  askedAt = Date.now();
  const account = who;
  if (account === null) return;
  if (unsentFor(account)) {
    await send();
    return;
  }
  let answer: KeysAnswer;
  try {
    answer = await api.get<KeysAnswer>('/v1/account/keys');
  } catch {
    return;
  }
  // Logged out or into another account meanwhile, or changed here meanwhile: this device's are the newer.
  if (who !== account || unsentFor(account)) return;
  writeLocal(OTHERS, { for: account, keys: othersOf(answer.keys) });
  if (answer.keys === null) {
    if (Object.keys(keptNow()).length > 0) await send();
    return;
  }
  known = json(keptAs(answer.keys));
  if (json(keptNow()) !== known) takeKept(answer.keys);
}

/** Logged in (App.tsx): the shortcuts follow this account from now on. */
export function followAccount(email: string) {
  who = email;
  known = null;
  // What another account left here is not this one's.
  const unsent = readLocal<unknown>(UNSENT, null);
  if (unsent !== null && unsent !== email) writeLocal(UNSENT, null);
  void ask();
}

/** Logged out: the shortcuts stay as they are, on this device only. */
export function leaveAccount() {
  who = null;
  known = null;
}

watchBindings((here) => {
  if (who === null) return;
  // Another tab made it, and sends it.
  if (!here) {
    known = json(keptNow());
    return;
  }
  if (json(keptNow()) === known) return;
  writeLocal(UNSENT, who);
  void send();
});

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (unsentFor(who)) void send();
  });
  document.addEventListener('visibilitychange', () => {
    if (who === null || document.visibilityState !== 'visible') return;
    if (Date.now() - askedAt < ASK_EVERY) return;
    void ask();
  });
}
