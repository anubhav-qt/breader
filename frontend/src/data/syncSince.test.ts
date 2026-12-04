import { describe, expect, it, vi } from 'vitest';
import { FIELDS, pullSince } from './sync';

vi.mock('../lib/api', () => ({ api: { onVia: () => {} }, ApiError: class ApiError extends Error {}, OfflineError: class OfflineError extends Error {} }));
vi.mock('../lib/store', () => ({ store: { get: async () => undefined, set: async () => {} }, readLocal: () => undefined }));
vi.mock('./shelf', () => ({ tokenForFile: () => null }));

describe('pullSince', () => {
  it('pulls the whole library once for a browser that never counted its fields', () => {
    expect(pullSince({ rev: 42 })).toBe(0);
  });

  it('pulls the whole library once for a browser that pulled with fewer fields', () => {
    expect(pullSince({ rev: 42, fields: FIELDS - 1 })).toBe(0);
  });

  it('pulls after its last revision once it has every field', () => {
    expect(pullSince({ rev: 42, fields: FIELDS })).toBe(42);
  });

  it('starts from the start on a browser that pulled nothing yet', () => {
    expect(pullSince({ rev: 0, fields: FIELDS })).toBe(0);
  });
});
