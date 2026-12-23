import { describe, expect, it } from 'vitest';
import { voiceModel } from '../src/engine/models.ts';

describe('a voice’s engine model', () => {
  it('is its language’s, sized as measured', () => {
    expect(voiceModel('phonon:everly')).toEqual({ key: 'phonon', mb: 400 });
    expect(voiceModel('phonon:sir-bramwell')).toEqual({ key: 'phonon', mb: 400 });
    expect(voiceModel('phonon:noemie')).toEqual({ key: 'phonon-fr', mb: 425 });
    expect(voiceModel('phonon:nele')).toEqual({ key: 'phonon-de', mb: 425 });
    expect(voiceModel('phonon:noa')).toEqual({ key: 'phonon-es', mb: 425 });
    expect(voiceModel('phonon:davi')).toEqual({ key: 'phonon-pt', mb: 425 });
    expect(voiceModel('phonon:yui')).toEqual({ key: 'phonon-ja', mb: 425 });
    expect(voiceModel('phonon:pawel')).toEqual({ key: 'phonon-pl', mb: 425 });
  });

  it('is no model for a voice that isn’t one', () => {
    expect(() => voiceModel('phonon:nope')).toThrow('No such voice: phonon:nope');
    expect(() => voiceModel('piper:lessac')).toThrow('No such voice');
  });
});
