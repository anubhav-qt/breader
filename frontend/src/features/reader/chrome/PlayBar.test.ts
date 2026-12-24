import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AiProgress } from '../../ai/progress';

/* The voices' button on the play row: its lines take colours only while an AI is reading the book. */

vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>();
  const useSyncExternalStore = <T>(on: (f: () => void) => () => void, get: () => T) => react.useSyncExternalStore(on, get, get);
  return { ...react, useSyncExternalStore };
});
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
vi.stubGlobal('location', new URL('http://localhost/'));
vi.stubGlobal('window', { location, addEventListener: () => undefined, removeEventListener: () => undefined });

const { PlayBar } = await import('./PlayBar');
const nothing = () => undefined;

/** The voices' button, as its tag is written. */
function voices(stage: AiProgress['stage'], percent = 0): string {
  const narration = { playing: false, listening: false, toggle: nothing, voiceLang: () => 'en' };
  const html = renderToStaticMarkup(createElement(PlayBar, {
    book: { kind: 'flow' }, narration, immersion: null, transport: null, panel: null, body: createRef<HTMLDivElement>(),
    music: 'ready', design: 'A', toggle: nothing, ai: { stage, percent }, ask: null,
  } as unknown as Parameters<typeof PlayBar>[0]));
  return html.match(/<button[^>]*pl-voices[^>]*>/)![0];
}

describe('the voices’ button', () => {
  it('shows and says the AI is reading while it is', () => {
    expect(voices('working', 16)).toContain('is-reading');
    expect(voices('working', 16)).toContain('aria-label="Voices and modes · AI reading along 16%"');
  });

  it.each(['off', 'queued', 'done'] as const)('is plain while the AI is %s', (stage) => {
    expect(voices(stage)).not.toContain('is-reading');
    expect(voices(stage)).toContain('aria-label="Voices and modes"');
  });
});
