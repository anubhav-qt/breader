import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type pg from 'pg';
import type { Command } from '../../../server/src/lib/admin.ts';

/*
 * The admin page's say over the marker (control.ts). The page keeps a book back, then asks for its
 * stop: by the time the marker acts on the stop, it must have the book kept back, or the next round
 * starts it again.
 */

process.env.AI_WORK = mkdtempSync(join(tmpdir(), 'breader-ai-test-'));
const control = await import('../control.ts');

test('a stop is acted on with the settings written before it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let held: string[] = [];
  const stop: Command = { id: 1, kind: 'stop', args: { id: 'abc', task: 'marks' } } as unknown as Command;
  const pool = {
    query: async (sql: string) => {
      if (sql.startsWith('UPDATE admin_commands')) {
        // Between the marker's two reads, the page keeps the book back, then asks for its stop.
        held = ['marks:abc'];
        return { rows: [stop] };
      }
      return { rows: [{ data: { held } }] };
    },
  } as unknown as pg.Pool;
  const seen: string[][] = [];
  const done = new Promise<void>((resolve) => {
    void control.controlLoop(pool, () => {}, () => {
      seen.push(control.control.held);
      resolve();
    });
  });
  await done;
  assert.deepEqual(seen, [['marks:abc']]);
});
