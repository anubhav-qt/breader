import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * A huge book's calls in a real, small heap (small-heap.mjs). The space for what is short-lived is kept
 * small, as the limit Node says counts it.
 */

const script = fileURLToPath(new URL('./small-heap.mjs', import.meta.url));

function runIn(heapMb: number, mode: string) {
  const env = { ...process.env, AI_WORK: mkdtempSync(join(tmpdir(), 'breader-small-heap-')) };
  return spawnSync(process.execPath, [`--max-old-space-size=${heapMb}`, '--max-semi-space-size=8', '--import', 'tsx', script, mode], { env, encoding: 'utf8', timeout: 60_000 });
}

test('more text than the heap holds, asked all at once, is answered without running out of memory', () => {
  const r = runIn(400, 'checked');
  assert.equal(r.status, 0, r.stderr.slice(0, 500));
  assert.match(r.stdout, /all 60 answered/);
});

test('the same calls unchecked do run out of it: the check is what saves them', () => {
  const r = runIn(400, 'unchecked');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /heap out of memory/);
});
