import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoadedBook } from '../../../books/types';
import type { ChromeProps } from './types';

/*
 * A PDF whose words can't be read is only its pages, so nothing on them can light up: its play row,
 * voice sheet, keys and Aa never name Immersive or offer what only it uses, though it's the mode
 * picked. Any other book's do, and so do those of a PDF read as text, whichever way it's shown.
 */

// Drawn to text in Node, where React wants a store's value for a server too: the same one.
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>();
  const useSyncExternalStore = <T>(on: (f: () => void) => () => void, get: () => T) => react.useSyncExternalStore(on, get, get);
  return { ...react, useSyncExternalStore };
});
// What a tap on each row of cards calls, by the row's label.
const taps = new Map<string, (v: unknown) => void>();
vi.mock('../Panels', async (original) => {
  const panels = await original<typeof import('../Panels')>();
  const Segmented: typeof panels.Segmented = (props) => {
    taps.set(props.label, props.onChange as (v: unknown) => void);
    return panels.Segmented(props);
  };
  return { ...panels, Segmented };
});
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
vi.stubGlobal('location', new URL('http://localhost/'));
vi.stubGlobal('window', { location, addEventListener: () => undefined, removeEventListener: () => undefined });

const { PlayBar } = await import('./PlayBar');
const { VoiceSheet } = await import('./VoiceSheet');
const { KeysPanel } = await import('./Instrument');
const { AppearancePanel } = await import('../Panels');
const { DEFAULTS } = await import('../settings');
const { setCanLight, setVoicePrefs, voicePrefs } = await import('../voice/prefs');

const IMMERSIVE = /immersive|light up|lights up|modes?\b|\bpace\b/i;
const nothing = () => undefined;
/** What's drawn, less its class names: no reader sees those. */
const drawn = (html: string) => html.replace(/ class="[^"]*"/g, '');

const narration: ChromeProps['narration'] = {
  playing: false, listening: false, toggle: nothing, read: nothing, stop: nothing, hush: nothing, resume: nothing,
  voiceLang: () => 'en', voicesIn: 'en', byHand: null, changeLang: nothing,
};

function playRow(kind: LoadedBook['kind']) {
  const book = { kind } as LoadedBook;
  return renderToStaticMarkup(createElement(PlayBar, {
    book, narration, immersion: null, transport: null, panel: null, body: createRef<HTMLDivElement>(),
    music: 'ready', letAi: undefined, design: 'A', toggle: nothing, ai: { stage: 'off' }, ask: null,
  } as unknown as Parameters<typeof PlayBar>[0]));
}

function sheet(canLight: boolean, onStart?: () => void) {
  return renderToStaticMarkup(createElement(VoiceSheet, {
    playing: false, onStart, onStop: onStart, canLight, two: 'ready', music: 'ready',
    ai: { stage: 'off' }, bookId: 'b1', castReady: false, lang: 'en', byHand: null,
  } as unknown as Parameters<typeof VoiceSheet>[0]));
}

const keys = (canLight: boolean) => renderToStaticMarkup(createElement(KeysPanel, { canLight }));

function aa(kind: LoadedBook['kind']) {
  return renderToStaticMarkup(createElement(AppearancePanel, { settings: DEFAULTS, kind, update: nothing }));
}

/** The step numbers a sheet shows, in order. */
const steps = (html: string) => [...html.matchAll(/class="vs-step-n"[^>]*>(\d)</g)].map((m) => Number(m[1]));

describe('with Immersive picked', () => {
  beforeEach(() => setVoicePrefs({ mode: 'immersive' }));

  it('a PDF with no words never names it', () => {
    setCanLight(false);
    expect(playRow('pdf')).toContain('Listen');
    expect(drawn(playRow('pdf'))).not.toMatch(IMMERSIVE);
    expect(sheet(false, nothing)).toContain('Speed');
    expect(drawn(sheet(false, nothing))).not.toMatch(IMMERSIVE);
    expect(drawn(sheet(false))).not.toMatch(IMMERSIVE);
  });

  it('any other book still offers it', () => {
    setCanLight(true);
    expect(playRow('flow')).toContain('Voices and modes');
    expect(sheet(true, nothing)).toContain('Immersive');
    expect(sheet(true)).toContain('Immersive');
  });

  it('a PDF’s keys leave out the light’s, and keep the rest', () => {
    expect(drawn(keys(false))).not.toMatch(IMMERSIVE);
    expect(keys(false)).toContain('Play or pause');
    expect(keys(true)).toContain('Start or pause Immersive’s light');
    // Only what works in a book: no manga panel's keys, nor the library's.
    expect(keys(true)).not.toContain('Next panel');
    expect(keys(true)).not.toContain('The guide');
  });

  it('a PDF’s Aa leaves out the voice bar’s switch, which only Immersive uses', () => {
    expect(aa('pdf')).toContain('As printed');
    expect(aa('pdf')).not.toContain('voice bar');
    expect(aa('manga')).not.toContain('voice bar');
    expect(aa('flow')).toContain('Always hide the voice bar');
  });

  it('a PDF read as text is offered both ways to show it, and the switch on its pages too', () => {
    const shown = (pdfAs: 'text' | 'pages') => renderToStaticMarkup(createElement(AppearancePanel, { settings: DEFAULTS, kind: pdfAs === 'text' ? 'flow' : 'pdf', update: nothing, pdfAs, canLight: true }));
    for (const html of [shown('text'), shown('pages')]) {
      expect(html).toContain('Show as');
      expect(html).toContain('Original');
      expect(html).toContain('Always hide the voice bar');
    }
    expect(shown('pages')).toContain('As printed');
    expect(shown('text')).not.toContain('As printed');
    expect(aa('flow')).not.toContain('Show as');
    expect(aa('pdf')).not.toContain('Show as');
  });

  it('picking 2 voices in a PDF’s sheet reads it with 2, and 1 with 1', () => {
    setCanLight(false);
    sheet(false, nothing);
    taps.get('Voices')!(2);
    expect(voicePrefs().count.normal).toBe(2);
    taps.get('Voices')!(1);
    expect(voicePrefs().count.normal).toBe(1);
  });

  it('the sheet’s steps count from 1 either way', () => {
    setCanLight(false);
    expect(steps(sheet(false, nothing))).toEqual([1, 2, 3]);
    setCanLight(true);
    expect(steps(sheet(true, nothing))).toEqual([1, 2, 3, 4]);
  });
});
