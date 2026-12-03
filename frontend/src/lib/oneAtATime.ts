/**
 * Wraps a task so a call made while an earlier one still runs does nothing: a double click on a
 * button runs it once. `busy` says whether one runs now.
 */
export function oneAtATime(task: () => Promise<void>) {
  let running = false;

  const run = async () => {
    if (running) return;
    running = true;
    try {
      await task();
    } finally {
      running = false;
    }
  };

  const busy = () => running;

  return { run, busy };
}
