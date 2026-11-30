import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { answered, backoffS, cool, coolingLeft, coolingOf, limitedNow, roundOf } from '../cooling.ts';

/*
 * Each model's backoff (cooling.ts): the cap holds with any jitter, calls out together count once,
 * and only an answer to a call asked since the last failure clears it.
 */

let made = 0;
const model = () => `test/cool-${++made}`;
const rate = { base: 60, cap: 900, limited: true };

function pinned(t: TestContext, random = 0.5) {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  t.mock.method(Math, 'random', () => random);
}

test('the waits double from the first, and the longest jitter never passes the cap', (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  assert.deepEqual([1, 2, 3, 4, 5, 9].map((n) => backoffS(n, 60, 900)), [60, 120, 240, 480, 600, 600]);
  t.mock.method(Math, 'random', () => 0.9999);
  assert.ok(backoffS(50, 60, 900) <= 900);
  assert.ok(backoffS(50, 60, 900) > 899);
  t.mock.method(Math, 'random', () => 0);
  assert.equal(backoffS(50, 60, 900), 300);
});

test('a Retry-After longer than the cap waits the cap', (t) => {
  pinned(t, 0.9999);
  const m = model();
  cool(m, { ...rate, retryAfterS: 3600 });
  assert.equal(coolingLeft(m, 0), 900_000);
});

test('a short Retry-After is kept, with a few seconds of jitter', (t) => {
  pinned(t);
  const m = model();
  cool(m, { ...rate, retryAfterS: 20 });
  assert.equal(coolingLeft(m, 0), 25_000);
});

test('calls out together that fail together count once', (t) => {
  pinned(t);
  const m = model();
  const asked = [roundOf(m), roundOf(m), roundOf(m)];
  const counted = asked.map((r) => cool(m, rate, r));
  assert.deepEqual(counted, [true, false, false]);
  assert.equal(coolingOf(m).strikes, 1);
  assert.equal(coolingLeft(m, 0), 60_000);
});

test('a call asked after the wait that fails again counts, and the wait doubles', (t) => {
  pinned(t);
  const m = model();
  cool(m, rate, roundOf(m));
  t.mock.timers.setTime(60_000);
  assert.equal(cool(m, rate, roundOf(m)), true);
  assert.equal(coolingLeft(m, 60_000), 120_000);
});

test('an answer to a call asked before the 429 leaves the backoff as it is', (t) => {
  pinned(t);
  const m = model();
  const before = roundOf(m);
  cool(m, rate, roundOf(m));
  answered(m, before);
  assert.equal(coolingLeft(m, 0), 60_000);
  assert.equal(limitedNow(m, 0), true);
  assert.equal(coolingOf(m).strikes, 1);
});

test('an answer to a call asked since the 429 clears it', (t) => {
  pinned(t);
  const m = model();
  cool(m, rate, roundOf(m));
  t.mock.timers.setTime(60_000);
  answered(m, roundOf(m));
  assert.equal(coolingLeft(m, 60_000), 0);
  assert.equal(coolingOf(m).strikes, 0);
});

test('a model is one model, by its NVIDIA id or the harness’s alias', (t) => {
  pinned(t);
  cool('nvidia/same-model', rate);
  assert.equal(coolingLeft('nim-nvidia--same-model', 0), 60_000);
});
