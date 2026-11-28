import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLIPS_DIR, clipName, langsFrom, missingClips } from '../src/speech/clips.ts';

describe('voice clips', () => {
  it('are named as the app looks for them', () => {
    expect(clipName('phonon:noemie', 'greeting')).toBe('phonon-noemie-greeting.m4a');
    expect(clipName('phonon:lucia-sol', 'question')).toBe('phonon-lucia-sol-question.m4a');
  });

  it('every English one is in the app already', () => {
    expect(missingClips(CLIPS_DIR, ['en'])).toEqual([]);
  });

  it('only the missing ones are made, three for each voice of the languages asked', () => {
    const dir = mkdtempSync(join(tmpdir(), 'breader-clips-'));
    expect(missingClips(dir, ['fr']).length).toBe(15 * 3);
    expect(missingClips(dir, ['fr', 'de', 'es', 'pt']).length).toBe(65 * 3);
    writeFileSync(join(dir, 'phonon-noemie-greeting.m4a'), '');
    const left = missingClips(dir, ['fr']);
    expect(left.length).toBe(15 * 3 - 1);
    expect(left[0]).toEqual({ key: 'phonon:noemie', lang: 'fr', part: 'narration' });
  });

  it('takes the languages asked, every one when none is, and no others', () => {
    expect(langsFrom([])).toEqual(['en', 'fr', 'de', 'es', 'pt']);
    expect(langsFrom(['de', 'pt'])).toEqual(['de', 'pt']);
    expect(() => langsFrom(['it'])).toThrow('Not a language read aloud: it');
  });
});
