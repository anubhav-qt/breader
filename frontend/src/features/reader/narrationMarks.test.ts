// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { AiVoicesResponse } from '@breader/shared/ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewHandle } from './FlowView';
import type { Sentence } from './narration';
import type { VoiceInfo } from './voice/catalog';
import type { Marks } from './voice/two';

/*
 * 2 voices' marks that come while a voice reads (narration.ts): the voice goes on as it is, never
 * says a sentence again or stops to ask for a download, and reads in two from the next play.
 */

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
vi.stubGlobal('Worker', class {});
vi.stubGlobal('Audio', class {});
vi.mock('../../lib/api', () => ({ api: { onVia: () => () => {} } }));
vi.mock('../../data/sync', () => ({ hasKey: () => true, flush: async () => {}, recordNow: () => undefined }));
vi.mock('../design/round', () => ({ useRound: () => ({ fake: 'live' }) }));
vi.mock('./able', () => ({ checkDevice: async () => {}, useAble: () => ({ voice: true }), voiceHere: () => true, handheld: () => false }));

/** What was said, as "voice: words", and the end of what's being said now. */
const spoken: string[] = [];
let finish: () => void = () => {};
let missing = 0;
vi.mock('./voice/speaker', () => ({
  failed: () => {}, hold: () => {}, letGoKeys: () => {}, release: () => {}, retry: () => {}, setLoudness: () => {}, showWaiting: () => {}, unlock: () => {},
  missingAll: async (vs: VoiceInfo[]) => (vs.length > 1 ? missing : 0),
  prepare: async () => {},
  synth: async (v: VoiceInfo, text: string) => ({ v, text }),
  play: ({ v, text }: { v: VoiceInfo; text: string }) => {
    spoken.push(`${v.gender}: ${text.trim()}`);
    let end: (how: string) => void = () => {};
    const done = new Promise((r) => { end = r; });
    finish = () => end('ended');
    return { done, time: () => 0, stop: () => end('stopped'), refusal: null };
  },
}));

const { useNarration } = await import('./narration');
const { setVoicePrefs } = await import('./voice/prefs');
const { marksOf } = await import('./voice/two');

const TEXT = ['He came in.', '“Hello,” he said.', 'She looked up.', 'He sat down.'];
const page = TEXT.map((text, i) => ({ section: 0, block: i, start: 0, end: text.length, text })) as unknown as Sentence[];
const listen = {
  at: () => 0, from: async () => page, section: async (i: number) => (i === 0 ? page : null), print: async () => 'p0',
  show: () => true, onScreen: () => true, clear: () => {}, reach: () => {},
};
const view = { current: { listen } as unknown as ViewHandle };
/** “Hello,” is a man's, and the rest the reader's pick for no point of view, a woman's. */
const answer: AiVoicesResponse = { made: 'a', sections: ['p0'], narration: [], spans: [[0, 1, 0, 8, 'M']] };
const since: Marks = { ...marksOf(answer), since: true };
const opened: Marks = { ...marksOf(answer), since: false };

let narration: ReturnType<typeof useNarration>;
const openSheet = vi.fn();
let root: ReturnType<typeof createRoot>;
function Book({ marks }: { marks: Marks | null }) {
  narration = useNarration(view, true, null, openSheet, { title: 'A' }, undefined, undefined, marks, 'b1', { book: { id: 'b1', lang: 'en' }, browser: false, onOther: () => {}, onAsk: () => {} } as unknown as Parameters<typeof useNarration>[9]);
  return null;
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 120)); });
async function show(marks: Marks | null) {
  await act(async () => root.render(createElement(Book, { marks })));
  await settle();
}
async function next() {
  finish();
  await settle();
}

beforeEach(async () => {
  spoken.length = 0;
  missing = 0;
  openSheet.mockClear();
  setVoicePrefs({ mode: 'normal', count: { normal: 2, immersive: 2 }, noPov: 'F' });
  root = createRoot(document.createElement('div'));
  await show(null);
  await act(async () => narration.start());
  await settle();
});
afterEach(() => act(() => root.unmount()));

describe('marks that come while a voice reads', () => {
  it('change nothing till the next play, which reads in two from there', async () => {
    expect(spoken).toEqual(['F: He came in.']);
    missing = 5_000_000;
    await show(since);
    expect(spoken).toHaveLength(1);
    await next();
    expect(spoken[1]).toBe('F: “Hello,” he said.');
    expect(narration.playing).toBe(true);
    expect(openSheet).not.toHaveBeenCalled();

    missing = 0;
    await act(async () => narration.toggle());
    await act(async () => narration.start());
    await settle();
    expect(spoken[2]).toBe('M: “Hello,”');
    await next();
    expect(spoken[3]).toBe('F: he said.');
  });

  it('never say the sentence again with one voice picked, and 2 voices picked then read at once', async () => {
    await act(async () => setVoicePrefs({ count: { normal: 1, immersive: 1 } }));
    await settle();
    await next();
    const before = spoken.length;
    await show(since);
    expect(spoken).toHaveLength(before);
    await act(async () => setVoicePrefs({ count: { normal: 2, immersive: 2 } }));
    await settle();
    expect(spoken[spoken.length - 1]).toBe('M: “Hello,”');
  });

  it('are used at once when the book had them as it opened', async () => {
    await show(opened);
    await next();
    expect(spoken).toContain('M: “Hello,”');
  });
});
