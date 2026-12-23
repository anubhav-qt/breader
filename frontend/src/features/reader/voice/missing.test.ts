// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Want } from './store';

/* What a reader is asked about before a voice downloads. */

vi.mock('../../../lib/api', () => ({ api: { onVia: () => {} }, ApiError: class ApiError extends Error {}, OfflineError: class OfflineError extends Error {} }));

/** The files not on this device. */
let gone: string[] = [];
vi.mock('./store', async (from) => ({ ...(await from<object>()), has: async (w: Want) => !gone.includes(w.name) }));

const { missingAll } = await import('./speaker');
const { engineFiles, voiceByKey, voiceWant, weight } = await import('./catalog');

const everly = voiceByKey('phonon:everly')!;
const { wasm, model } = engineFiles('en');
beforeEach(() => { gone = []; });

describe('what voices still have to download', () => {
  it('is nothing once they’re here', async () => {
    expect(await missingAll([everly])).toBe(0);
  });

  it('is nothing to ask about when only Phonon’s own runtime changed', async () => {
    gone = [wasm.name];
    expect(await missingAll([everly])).toBe(0);
  });

  it('counts the runtime with a model or a voice', async () => {
    gone = [wasm.name, model.name];
    expect(await missingAll([everly])).toBe(weight([wasm, model]));
    gone = [wasm.name, voiceWant(everly).name];
    expect(await missingAll([everly])).toBe(weight([wasm, voiceWant(everly)]));
  });

  it('counts a voice on its own', async () => {
    gone = [voiceWant(everly).name];
    expect(await missingAll([everly])).toBe(weight([voiceWant(everly)]));
  });
});
