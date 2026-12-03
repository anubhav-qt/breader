import { describe, expect, it } from 'vitest';
import { oneAtATime } from './oneAtATime';

/** A task that runs until `finish` is called. */
function slowTask() {
  let runs = 0;
  let finish = () => {};
  const task = () => {
    runs += 1;
    return new Promise<void>((done) => {
      finish = done;
    });
  };
  return { task, runs: () => runs, finish: () => finish() };
}

describe('oneAtATime', () => {
  it('runs a second call made while the first runs not at all', async () => {
    const slow = slowTask();
    const add = oneAtATime(slow.task);
    const first = add.run();
    void add.run();
    void add.run();
    expect(slow.runs()).toBe(1);
    expect(add.busy()).toBe(true);
    slow.finish();
    await first;
    expect(add.busy()).toBe(false);
  });

  it('runs again once the first is done', async () => {
    const slow = slowTask();
    const add = oneAtATime(slow.task);
    const first = add.run();
    slow.finish();
    await first;
    const second = add.run();
    expect(slow.runs()).toBe(2);
    slow.finish();
    await second;
  });

  it('runs again after the first failed', async () => {
    let runs = 0;
    const add = oneAtATime(async () => {
      runs += 1;
      if (runs === 1) throw new Error('offline');
    });
    await expect(add.run()).rejects.toThrow('offline');
    expect(add.busy()).toBe(false);
    await add.run();
    expect(runs).toBe(2);
  });
});
