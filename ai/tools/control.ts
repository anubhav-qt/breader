import type pg from 'pg';
import { ADMIN_DEFAULTS, type AdminState } from '../../shared/src/admin.ts';
import { readAdminState, takeCommands, type Command } from '../../server/src/lib/admin.ts';
import { failed, worked } from './health.ts';

/*
 * The admin page's say over the marker (shared/src/admin.ts): its settings, and the books kept back
 * or asked to go next, read every LOOK_MS; and what the page asks once (a book tried again now,
 * stopped, or its step done again), taken from admin_commands as soon as it's seen. While a page is
 * open, the server says so every 20 s ('watching'), and the marker's live view goes every second.
 */

const LOOK_MS = 2_000;
/** What the heartbeat calls this loop when it fails (health.ts). */
const LOOKING = 'reading the admin page';
export const MARKER_COMMANDS = ['retry', 'stop', 'redo', 'watching', 'models', 'stop-call'];

/** The page's settings as last read. */
export let control: AdminState = ADMIN_DEFAULTS;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Keeps `control` current for good, calling `changed` when it changes and `asked` with each
 * command. A database that doesn't answer leaves the last settings in place.
 */
export async function controlLoop(pool: pg.Pool, changed: (s: AdminState) => void, asked: (c: Command) => void) {
  let last = JSON.stringify(control);
  for (;;) {
    try {
      // Commands first: the page keeps a book back before it asks for its stop, so the settings
      // read after a stop always have it, and no round starts the book again in between.
      const commands = await takeCommands(pool, MARKER_COMMANDS);
      try {
        const s = await readAdminState(pool);
        const now = JSON.stringify(s);
        if (now !== last) {
          control = s;
          last = now;
          changed(s);
        }
      } finally {
        for (const c of commands) asked(c);
      }
      worked(LOOKING);
    } catch (e) {
      // Looked at again in a moment; said in the log and on the heartbeat meanwhile.
      failed(LOOKING, e);
    }
    await sleep(LOOK_MS);
  }
}

/** Reads the settings once, before the first round. */
export async function readControl(pool: pg.Pool): Promise<AdminState> {
  try {
    control = await readAdminState(pool);
  } catch (e) {
    // The defaults, until the loop reads them.
    failed(LOOKING, e);
  }
  return control;
}
