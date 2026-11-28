import { describe, expect, it } from 'vitest';
import { VOICES } from '@breader/shared/voices';
import { fetchAhead, makeEngineApp, type Pool } from '../src/engine/serve.ts';

/*
 * The ThinkPad's engine fetches every voice's files while quiet (serve.ts fetchAhead), so the first
 * reader of a language never waits for its model.
 */

const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Files that only note which voice was asked for, failing those in `failing` until they're taken out. */
function fakeFiles(failing = new Set<string>()) {
  const asked: string[] = [];
  return {
    asked,
    failing,
    ensure: async (key: string) => {
      asked.push(key);
      if (failing.has(key)) throw new Error('offline');
      return { wasm: '', model: '', tokenizer: '', config: '', voice: '', lang: 'en' as const };
    },
  };
}

const langOf = (key: string) => VOICES.find((v) => v.key === key)!.lang;

describe('fetching every voice ahead', () => {
  it('fetches each voice once, every language’s model first', async () => {
    const files = fakeFiles();
    await fetchAhead(files, () => true, new AbortController().signal, 5, 5);
    expect([...files.asked].sort()).toEqual(VOICES.map((v) => v.key).sort());
    const langs = new Set(VOICES.map((v) => v.lang));
    const firsts = files.asked.slice(0, langs.size).map(langOf);
    expect(new Set(firsts)).toEqual(langs);
  });

  it('waits while the engine is busy', async () => {
    const files = fakeFiles();
    let quiet = false;
    const going = fetchAhead(files, () => quiet, new AbortController().signal, 5, 5);
    await later(40);
    expect(files.asked).toHaveLength(0);
    quiet = true;
    await going;
    expect(files.asked).toHaveLength(VOICES.length);
  });

  it('tries a voice that failed again later', async () => {
    const one = VOICES[3].key;
    const files = fakeFiles(new Set([one]));
    const going = fetchAhead(files, () => true, new AbortController().signal, 5, 30);
    await later(10);
    expect(files.asked.filter((k) => k === one)).toHaveLength(1);
    files.failing.clear();
    await going;
    expect(files.asked.filter((k) => k === one)).toHaveLength(2);
  });

  it('ends when the engine does', async () => {
    const files = fakeFiles();
    const stop = new AbortController();
    const going = fetchAhead(files, () => false, stop.signal, 60_000, 60_000);
    stop.abort();
    await going;
    expect(files.asked).toHaveLength(0);
  });

  it('starts only once the engine has been quiet a while, not as it starts', async () => {
    const files = { ...fakeFiles(), progress: async () => ({ loaded: 0, total: 0 }) };
    const stop = new AbortController();
    const pool = { run: async () => ({}), stop: () => {}, close: async () => {} } as unknown as Pool;
    makeEngineApp({ pool, size: { workers: 1, panelWorkers: 0, threads: 1, budgetMb: 512, lowMb: 0 }, cores: 1, speechDir: '/nowhere', panel: null, files, ahead: stop.signal });
    await later(30);
    expect(files.asked).toHaveLength(0);
    stop.abort();
  });
});
