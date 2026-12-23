import { existsSync } from 'node:fs';
import manifest from '@breader/shared/voice-files.json';
import { langFor, LANGS, modelFiles, readersIn, SAMPLE_PARTS, SAMPLES, SPOKEN_WPM, VOICES, voiceFile } from '@breader/shared/voices';
import { describe, expect, it } from 'vitest';
import { DEFAULTS, voiceByKey } from './catalog';

/*
 * Every language read aloud has all it needs: voices of both kinds, a model, each file pinned to
 * Gradium's own by its size and SHA-256, a sample to hear, and a speed.
 */

interface HostedFile { source?: string; from?: string; path?: string; size: number; sha256: string }
const files = manifest.files as Record<string, HostedFile>;

/** The model repository each language's files must come from. */
const repoOf = (lang: string) => (lang === 'en' ? 'gradium/phonon-31m-en/' : `gradium/phonon-40m-${lang}/`);

describe('the languages read aloud', () => {
  it('are Phonon’s 15, the first five first', () => {
    expect(LANGS).toEqual(['en', 'fr', 'de', 'es', 'pt', 'ar', 'nl', 'fi', 'hi', 'it', 'ja', 'ko', 'no', 'pl', 'sv']);
  });

  it.each(LANGS)('%s has its model, from its own repository', (lang) => {
    const names = Object.values(modelFiles(lang));
    expect(names.length).toBeGreaterThanOrEqual(3);
    const own = names.filter((n) => n !== 'phonon-wasm');
    for (const name of own) {
      const f = files[name];
      expect(f, name).toBeDefined();
      expect(f.source).toContain(`https://huggingface.co/${repoOf(lang)}resolve/`);
      expect(f.source).toMatch(/resolve\/[0-9a-f]{40}\//);
      expect(f.from).toBe(`https://models.breader.site/${f.path}`);
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.path).toContain(f.sha256.slice(0, 8));
      expect(f.size).toBeGreaterThan(0);
    }
  });

  it.each(LANGS)('%s has women’s and men’s voices, one of each to start with', (lang) => {
    const readers = readersIn(lang);
    expect(readers.length).toBeGreaterThanOrEqual(5);
    expect(new Set(readers.map((v) => v.gender))).toEqual(new Set(['F', 'M']));
    const start = DEFAULTS[lang];
    expect(voiceByKey(start.voice)?.lang).toBe(lang);
    expect(voiceByKey(start.pair.F)).toMatchObject({ lang, gender: 'F' });
    expect(voiceByKey(start.pair.M)).toMatchObject({ lang, gender: 'M' });
  });

  it.each(LANGS)('%s has a sample to say, and a speed', (lang) => {
    for (const part of SAMPLE_PARTS) expect(SAMPLES[lang][part].length).toBeGreaterThan(5);
    expect(SPOKEN_WPM[lang]).toBeGreaterThan(80);
    expect(SPOKEN_WPM[lang]).toBeLessThan(220);
  });
});

describe('the voices', () => {
  it('each speak the language of where they are from', () => {
    const spokenIn = { US: 'en', UK: 'en', FR: 'fr', DE: 'de', ES: 'es', MX: 'es', BR: 'pt', NL: 'nl', FI: 'fi', IN: 'hi', IT: 'it', JP: 'ja', KR: 'ko', NO: 'no', PL: 'pl', SE: 'sv' };
    for (const v of VOICES) {
      if (v.accent) expect(v.lang, v.key).toBe(spokenIn[v.accent]);
      else expect(['ar', 'en'], v.key).toContain(v.lang);
    }
  });

  it('each have a file of their own, and clips to hear before it downloads', () => {
    const sums = new Set<string>();
    for (const v of VOICES) {
      const f = files[voiceFile(v)];
      expect(f, v.key).toBeDefined();
      sums.add(f.sha256);
      for (const clip of Object.values(voiceByKey(v.key)!.sample.parts)) {
        expect(existsSync(new URL(`../../../../public${clip}`, import.meta.url)), clip).toBe(true);
      }
    }
    expect(sums.size).toBe(VOICES.length);
  });
});

describe('langFor', () => {
  it('goes by the language, never the country', () => {
    expect(langFor('pt-PT')).toBe('pt');
    expect(langFor('pt-BR')).toBe('pt');
    expect(langFor('EN-us')).toBe('en');
  });

  it('knows a language’s other codes', () => {
    expect(langFor('nb')).toBe('no');
    expect(langFor('nn-NO')).toBe('no');
    expect(langFor('arz')).toBe('ar');
  });

  it('is none for a language with no voices, and one that couldn’t be told', () => {
    for (const code of ['zh', 'da', 'he', 'und', 'mis', '', 'constructor']) expect(langFor(code), code).toBeNull();
  });
});
