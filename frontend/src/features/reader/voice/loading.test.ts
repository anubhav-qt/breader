// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reply, Request } from './tts.worker';

/*
 * What shows as loading (speaker.ts): a voice the reader waits on, and never one that a sentence made
 * ahead loads by itself for the next person to speak, which would bring the controls up over the page.
 */

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
vi.mock('../../../lib/api', () => ({ api: { onVia: () => {} }, ApiError: class ApiError extends Error {}, OfflineError: class OfflineError extends Error {} }));
vi.mock('./store', async (from) => ({ ...(await from<object>()), has: async () => true }));
const place = vi.hoisted(() => ({ server: false }));
vi.mock('./prefs', () => ({ onServer: () => place.server }));
const server = vi.hoisted(() => ({ ready: vi.fn() }));
vi.mock('./server', () => ({ readyOnServer: server.ready, sayOnServer: async () => ({ audio: new Float32Array(1), rate: 1 }) }));

type Asked = Request & { id: number };

/** The engine's worker: it's asked, and the test answers when it likes. */
class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((e: { data: Reply }) => void) | null = null;
  asked: Asked[] = [];
  ended = false;
  constructor() { FakeWorker.all.push(this); }
  postMessage(m: Asked) { this.asked.push(m); }
  terminate() { this.ended = true; }

  find(type: Request['type'], key?: string) {
    const m = this.asked.find((a) => a.type === type && (!key || ('key' in a && a.key === key)));
    if (!m) throw new Error(`the engine wasn’t asked to ${type} ${key ?? ''}`);
    return m;
  }
  async reply(data: Reply) {
    await act(async () => this.onmessage!({ data }));
  }
}
vi.stubGlobal('Worker', FakeWorker);

const speaker = await import('./speaker');
const { engineFiles, voiceByKey, voiceWant } = await import('./catalog');

const everly = voiceByKey('phonon:everly')!;
const miles = voiceByKey('phonon:miles')!;
const zoey = voiceByKey('phonon:zoey')!;
const noemie = voiceByKey('phonon:noemie')!;
const engineSize = Object.values(engineFiles('en')).reduce((n, w) => n + w.size, 0);

let shown: ReturnType<typeof speaker.useLoadState>;
/** What showed as loading each time it was drawn. */
let showed: Array<string | null> = [];
let arrived = 0;
function Sheet() {
  shown = speaker.useLoadState();
  arrived = speaker.useArrived();
  showed.push(shown.key);
  return null;
}

const engine = () => FakeWorker.all[FakeWorker.all.length - 1];
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

/** Asks for something that may fail, and says how it went. */
async function ask(start: () => Promise<unknown>) {
  const went = { how: 'waiting' };
  await act(async () => {
    start().then(() => { went.how = 'done'; }, (e: Error) => { went.how = e.message; });
  });
  await settle();
  return went;
}
const prepare = (v = everly) => ask(() => speaker.prepare(v));
const madeAhead = (v = miles) => ask(() => speaker.synth(v, 'Hello.'));

const answer = (type: Request['type'], key?: string) => engine().reply({ id: engine().find(type, key).id, ok: true });
const fail = (error: string, type: Request['type'], key?: string) => engine().reply({ id: engine().find(type, key).id, ok: false, error });
const bytes = (name: string, n: number, type: Request['type'], key?: string) => engine().reply({ id: engine().find(type, key).id, progress: { name, bytes: n } });

/** The engine has started, and the reader's own voice is in. */
async function reading() {
  await prepare(everly);
  await answer('start');
  await settle();
  await answer('voice', everly.key);
  await settle();
  showed = [];
}

let root: Root;
beforeEach(async () => {
  FakeWorker.all = [];
  place.server = false;
  speaker.failed(null);
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(createElement(Sheet)));
  showed = [];
});
afterEach(async () => {
  await act(async () => root.unmount());
  speaker.release(true);
});

describe('a voice the reader waits on', () => {
  it('shows from the press until it’s in', async () => {
    const went = await prepare(everly);
    expect(shown).toMatchObject({ key: everly.key, loaded: 0, total: engineSize + voiceWant(everly).size, error: null });
    await bytes('model', 1000, 'start');
    expect(shown.loaded).toBe(1000);
    await answer('start');
    await settle();
    await bytes(voiceWant(everly).name, 50, 'voice', everly.key);
    expect(shown.loaded).toBe(1050);
    expect(went.how).toBe('waiting');
    await answer('voice', everly.key);
    await settle();
    expect(went.how).toBe('done');
    expect(shown).toMatchObject({ key: null, error: null });
  });

  it('shows nothing when it’s in already', async () => {
    await reading();
    expect((await prepare(everly)).how).toBe('done');
    expect(showed).toEqual([]);
  });

  it('says why when it can’t come, and the next try has an engine of its own', async () => {
    const went = await prepare(everly);
    await fail('No room.', 'start');
    await settle();
    expect(went.how).toBe('No room.');
    expect(shown).toMatchObject({ key: null, error: 'No room.' });
    expect(engine().ended).toBe(true);
    await prepare(everly);
    expect(FakeWorker.all).toHaveLength(2);
    expect(shown).toMatchObject({ key: everly.key, error: null });
  });
});

describe('a voice a sentence made ahead loads', () => {
  it('never shows, and what’s left to download is counted again once it’s in', async () => {
    await reading();
    const before = arrived;
    const went = await madeAhead(miles);
    await bytes(voiceWant(miles).name, 10, 'voice', miles.key);
    expect(arrived).toBe(before);
    await answer('voice', miles.key);
    await settle();
    await answer('say', miles.key);
    await settle();
    expect(went.how).toBe('done');
    expect(showed.filter((key) => key !== null)).toEqual([]);
    expect(arrived).toBe(before + 1);
  });

  it('never shows either when the engine has to start again for it', async () => {
    await reading();
    speaker.release();
    await madeAhead(miles);
    expect(FakeWorker.all).toHaveLength(2);
    await bytes('model', 1000, 'start');
    await answer('start');
    await settle();
    await answer('voice', miles.key);
    await settle();
    expect(showed.filter((key) => key !== null)).toEqual([]);
  });

  it('says nothing by itself when it can’t come: reading aloud says so (narration.ts)', async () => {
    await reading();
    const went = await madeAhead(miles);
    await fail('No signal.', 'voice', miles.key);
    await settle();
    expect(went.how).toBe('No signal.');
    expect(shown).toMatchObject({ key: null, error: null });
  });

  it('shows, from as far as it’s got, once the reader waits on it', async () => {
    await reading();
    await madeAhead(miles);
    await bytes(voiceWant(miles).name, 100, 'voice', miles.key);
    const went = await prepare(miles);
    expect(shown).toMatchObject({ key: miles.key, loaded: 100, total: voiceWant(miles).size });
    await bytes(voiceWant(miles).name, 20, 'voice', miles.key);
    expect(shown.loaded).toBe(120);
    expect(engine().asked.filter((m) => m.type === 'voice')).toHaveLength(2);
    await answer('voice', miles.key);
    await settle();
    expect(went.how).toBe('done');
    expect(shown.key).toBeNull();
  });

  it('says why it couldn’t come to a reader who waits on it', async () => {
    await reading();
    await madeAhead(miles);
    const went = await prepare(miles);
    await fail('No signal.', 'voice', miles.key);
    await settle();
    expect(went.how).toBe('No signal.');
    expect(shown).toMatchObject({ key: null, error: 'No signal.' });
  });
});

describe('two at once', () => {
  it('a quiet one neither moves nor ends what shows', async () => {
    await reading();
    await madeAhead(miles);
    await prepare(zoey);
    await bytes(voiceWant(miles).name, 100, 'voice', miles.key);
    expect(shown).toMatchObject({ key: zoey.key, loaded: 0 });
    await answer('voice', miles.key);
    await settle();
    expect(shown.key).toBe(zoey.key);
    await answer('voice', zoey.key);
    await settle();
    expect(shown.key).toBeNull();
  });

  it('a quiet one that fails takes the engine with it, and the reader is told why', async () => {
    await reading();
    await madeAhead(miles);
    const went = await prepare(zoey);
    await fail('No signal.', 'voice', miles.key);
    await settle();
    expect(went.how).toBe('No signal.');
    expect(shown).toMatchObject({ key: null, error: 'No signal.' });
  });

  it('the engine’s files count for a voice that waits on them too, whoever started it', async () => {
    await madeAhead(miles);
    await bytes('model', 1000, 'start');
    await prepare(everly);
    expect(shown).toMatchObject({ key: everly.key, loaded: 1000, total: engineSize + voiceWant(everly).size });
    await bytes('model', 500, 'start');
    expect(shown.loaded).toBe(1500);
    await answer('start');
    await settle();
    await prepare(zoey);
    expect(shown).toMatchObject({ loaded: 0, total: voiceWant(zoey).size });
  });

  it('the later of two the reader asked for stays, whatever becomes of the first', async () => {
    await reading();
    await prepare(miles);
    await prepare(zoey);
    expect(shown.key).toBe(zoey.key);
    await answer('voice', miles.key);
    await settle();
    expect(shown.key).toBe(zoey.key);
  });

  it('a book in another language takes over, with no error for the voice let go', async () => {
    const first = await prepare(everly);
    await prepare(noemie);
    expect(FakeWorker.all[0].ended).toBe(true);
    expect(first.how).toBe('Stopped');
    expect(shown).toMatchObject({ key: noemie.key, error: null });
  });

  it('one let go for a quiet one in another language ends with no error either', async () => {
    await prepare(everly);
    await madeAhead(noemie);
    expect(FakeWorker.all[0].ended).toBe(true);
    expect(shown).toMatchObject({ key: null, error: null });
  });

  it('waiting for the book’s language isn’t ended by a voice from before', async () => {
    await reading();
    await prepare(miles);
    await act(async () => speaker.showWaiting(true));
    await bytes(voiceWant(miles).name, 100, 'voice', miles.key);
    await answer('voice', miles.key);
    await settle();
    expect(shown).toMatchObject({ key: speaker.WAITING, loaded: 0 });
    await act(async () => speaker.showWaiting(false));
    expect(shown.key).toBeNull();
  });
});

describe('a voice made ready on the server', () => {
  it('shows how far the server says, until it’s ready, and never again', async () => {
    place.server = true;
    let ready: () => void = () => {};
    server.ready.mockImplementationOnce((_, onBytes: (loaded: number, total: number) => void) => {
      onBytes(5, 50);
      return new Promise<void>((resolve) => { ready = resolve; });
    });
    const went = await prepare(everly);
    expect(shown).toMatchObject({ key: everly.key, loaded: 5, total: 50 });
    ready();
    await settle();
    expect(went.how).toBe('done');
    expect(shown.key).toBeNull();
    showed = [];
    expect((await prepare(everly)).how).toBe('done');
    expect(showed).toEqual([]);
  });

  it('says why it can’t, and asks again the next time', async () => {
    place.server = true;
    server.ready.mockRejectedValueOnce(new Error('Away.'));
    expect((await prepare(miles)).how).toBe('Away.');
    expect(shown).toMatchObject({ key: null, error: 'Away.' });
    server.ready.mockResolvedValueOnce(undefined);
    expect((await prepare(miles)).how).toBe('done');
    expect(shown).toMatchObject({ key: null, error: null });
  });
});
