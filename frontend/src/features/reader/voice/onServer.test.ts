import { beforeEach, describe, expect, it, vi } from 'vitest';
import { voiceByKey } from './catalog';

/*
 * Where reading aloud happens (prefs.ts readsOnServer): a phone has a switch, on to start with;
 * anything else reads on the server only when it can't keep up.
 * Each language has its own voice picked, and its own pair for 2 voices.
 * A book whose words can't light up reads in Normal.
 */

// Whether this device keeps up, and which voices the server has: each test sets them.
const device = vi.hoisted(() => ({ here: true, lacks: new Set<string>() }));
vi.mock('../able', () => ({ voiceHere: () => device.here }));
vi.mock('./server', () => ({ serverHas: (v: { key: string }) => !device.lacks.has(v.key), speechAllowed: () => true }));

// The tests run in Node: this device's storage, kept in a map.
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => { kept.set(k, v); },
});

const load = async () => {
  vi.resetModules();
  return import('./prefs');
};

const reset = () => {
  kept.clear();
  device.here = true;
  device.lacks.clear();
};

describe('a book whose words can’t light up (a PDF)', () => {
  beforeEach(reset);

  it('reads in Normal, at Normal’s speed, though Immersive is picked', async () => {
    const m = await load();
    m.setVoicePrefs({ mode: 'immersive', rate: 1.25, pace: 600 });
    expect(m.rateOf(m.voicePrefs(), 'en')).toBe(2);
    m.setCanLight(false);
    expect(m.voicePrefs().mode).toBe('normal');
    expect(m.rateOf(m.voicePrefs(), 'en')).toBe(1.25);
  });

  it('has Immersive’s pace said in each language: a slower-spoken one is played faster', async () => {
    const m = await load();
    const { SPOKEN_WPM } = await import('@breader/shared/voices');
    m.setVoicePrefs({ mode: 'immersive', pace: SPOKEN_WPM.fi });
    expect(m.rateOf(m.voicePrefs(), 'fi')).toBe(1);
    expect(m.rateOf(m.voicePrefs(), 'en')).toBeLessThan(1);
    expect(m.spokenWpm(m.voicePrefs(), 'fi')).toBe(SPOKEN_WPM.fi);
    m.setVoicePrefs({ mode: 'normal', rate: 1.5 });
    expect(m.spokenWpm(m.voicePrefs(), 'ja')).toBe(1.5 * SPOKEN_WPM.ja);
  });

  it('stays in Normal as other choices change', async () => {
    const m = await load();
    m.setVoicePrefs({ mode: 'immersive' });
    m.setCanLight(false);
    m.setVoicePrefs({ rate: 1.5 });
    expect(m.voicePrefs().mode).toBe('normal');
    expect(m.voicePrefs().rate).toBe(1.5);
  });

  it('leaves Immersive picked for the next book, on this visit and the next', async () => {
    const m = await load();
    m.setVoicePrefs({ mode: 'immersive' });
    m.setCanLight(false);
    m.setVoicePrefs({ rate: 1.5 });
    m.setCanLight(true);
    expect(m.voicePrefs().mode).toBe('immersive');
    const again = await load();
    expect(again.voicePrefs().mode).toBe('immersive');
  });

  it('reads with as many voices as were picked in Immersive', async () => {
    const m = await load();
    m.setVoicePrefs({ mode: 'immersive' });
    m.setVoiceCount(2);
    m.setCanLight(false);
    expect(m.voicePrefs().count.normal).toBe(2);
    // Normal's own count is as it was.
    m.setCanLight(true);
    expect(m.voicePrefs().count).toEqual({ normal: 1, immersive: 2 });
  });

  it('takes a new count, kept for the mode picked', async () => {
    const m = await load();
    m.setVoicePrefs({ mode: 'immersive' });
    m.setVoiceCount(2);
    m.setCanLight(false);
    m.setVoiceCount(1);
    expect(m.voicePrefs().count.normal).toBe(1);
    m.setVoiceCount(2);
    expect(m.voicePrefs().count.normal).toBe(2);
    m.setCanLight(true);
    expect(m.voicePrefs().count).toEqual({ normal: 1, immersive: 2 });
  });

  it('keeps Normal’s count where Normal is picked', async () => {
    const m = await load();
    m.setVoicePrefs({ mode: 'normal', count: { normal: 1, immersive: 2 } });
    m.setCanLight(false);
    expect(m.voicePrefs().count.normal).toBe(1);
  });
});

describe('read on server', () => {
  beforeEach(reset);

  it('is on for a phone to start with', async () => {
    const m = await load();
    expect(m.voicePrefs().server).toBe(true);
    expect(m.readsOnServer(true, true, true)).toBe(true);
  });

  it('a phone with it off reads itself, even a slow one', async () => {
    const m = await load();
    m.setVoicePrefs({ server: false });
    expect(m.readsOnServer(true, true, true)).toBe(false);
    expect(m.readsOnServer(true, false, true)).toBe(false);
  });

  it('is kept on this device', async () => {
    const first = await load();
    first.setVoicePrefs({ server: false });
    const again = await load();
    expect(again.voicePrefs().server).toBe(false);
  });

  it('never reads on the server where it is not open to this account', async () => {
    const m = await load();
    expect(m.readsOnServer(false, false, true)).toBe(false);
    expect(m.readsOnServer(false, false, false)).toBe(false);
  });

  it('a computer reads on the server only when too slow, whatever the switch', async () => {
    const m = await load();
    expect(m.readsOnServer(true, true, false)).toBe(false);
    expect(m.readsOnServer(true, false, false)).toBe(true);
    m.setVoicePrefs({ server: false });
    expect(m.readsOnServer(true, false, false)).toBe(true);
  });
});

describe('voices in each language', () => {
  beforeEach(reset);
  const key = (v: { key: string }) => v.key;

  it('each language starts with its own first voice and pair', async () => {
    const m = await load();
    expect(key(m.pickedIn('en'))).toBe('phonon:everly');
    expect(key(m.pickedIn('fr'))).toBe('phonon:noemie');
    expect(key(m.pickedIn('de'))).toBe('phonon:nele');
    expect(m.pairFor('es').F.key).toBe('phonon:noa');
    expect(m.pairFor('es').M.key).toBe('phonon:marcos');
    expect(m.pairFor('pt').M.key).toBe('phonon:davi');
  });

  it('a pick in one language leaves the others as they were, and is kept', async () => {
    const m = await load();
    m.pickVoice(voiceByKey('phonon:zoey')!);
    m.pickVoice(voiceByKey('phonon:coralie')!);
    expect(key(m.pickedIn('fr'))).toBe('phonon:coralie');
    expect(key(m.pickedIn('en'))).toBe('phonon:zoey');
    expect(key(m.pickedIn('de'))).toBe('phonon:nele');
    const again = await load();
    expect(key(again.pickedIn('fr'))).toBe('phonon:coralie');
  });

  it('a voice of another language, or a character voice, is never a language’s pick', async () => {
    const m = await load();
    m.setVoicePrefs({ voice: { fr: 'phonon:everly', en: 'phonon:sir-bramwell', de: 'phonon:gone' } });
    expect(key(m.pickedIn('fr'))).toBe('phonon:noemie');
    expect(key(m.pickedIn('en'))).toBe('phonon:everly');
    expect(key(m.pickedIn('de'))).toBe('phonon:nele');
    m.setVoicePrefs({ pair: { fr: { F: 'phonon:everly', M: 'phonon:miles' } } });
    expect(m.pairFor('fr').F.key).toBe('phonon:noemie');
    expect(m.pairFor('fr').M.key).toBe('phonon:augustin');
  });

  it('2 voices pick a side in its own language only', async () => {
    const m = await load();
    m.pickSide(voiceByKey('phonon:arnaud')!);
    expect(m.pairFor('fr').F.key).toBe('phonon:noemie');
    expect(m.pairFor('fr').M.key).toBe('phonon:arnaud');
    expect(m.pairFor('en').M.key).toBe('phonon:miles');
  });

  it('on the server, a picked voice it lacks reads as the language’s first', async () => {
    const m = await load();
    m.setVoicePrefs({ voice: { fr: 'phonon:coralie' }, pair: { fr: { F: 'phonon:coralie', M: 'phonon:arnaud' } } });
    device.lacks.add('phonon:coralie');
    expect(key(m.voiceFor('fr')), 'reading here, the server doesn’t matter').toBe('phonon:coralie');
    device.here = false;
    expect(key(m.voiceFor('fr'))).toBe('phonon:noemie');
    expect(m.pairFor('fr').F.key).toBe('phonon:noemie');
    expect(m.pairFor('fr').M.key).toBe('phonon:arnaud');
  });

  it('picks from when there was only English become English’s', async () => {
    kept.set('breader.voice.v4', JSON.stringify({ voice: 'phonon:zoey', pair: { F: 'phonon:zoey', M: 'phonon:miles' }, rate: 1.5 }));
    const m = await load();
    expect(key(m.pickedIn('en'))).toBe('phonon:zoey');
    expect(m.pairFor('en').F.key).toBe('phonon:zoey');
    expect(key(m.pickedIn('fr'))).toBe('phonon:noemie');
    expect(m.voicePrefs().rate).toBe(1.5);
  });
});
