import { describe, expect, it, vi } from 'vitest';
import type { SyncedBook } from '@breader/shared/protocol';
import type { BookRecord } from '../books/types';
import { fromWire, toWire } from './sync';

vi.mock('../lib/api', () => ({ api: { onVia: () => {} }, ApiError: class ApiError extends Error {}, OfflineError: class OfflineError extends Error {} }));
vi.mock('../lib/store', () => ({ store: { get: async () => undefined, set: async () => {} }, readLocal: () => undefined }));
vi.mock('./shelf', () => ({ tokenForFile: () => null }));

const rec = (patch: Partial<BookRecord> = {}): BookRecord => ({
  id: 'b1',
  title: 'A series',
  author: '',
  format: 'CBZ',
  source: 'remote',
  url: 'mangadex:12345678-1234-1234-1234-123456789012:en',
  shared: false,
  addedAt: 1,
  words: 0,
  color: 'rose',
  progress: 0,
  line: '',
  lastOpened: 1,
  ...patch,
});
const synced = (patch: Partial<SyncedBook> = {}): SyncedBook => ({ ...toWire(rec()), edit: {}, ...patch }) as SyncedBook;

describe('a series’ 18+ mark on the wire', () => {
  it('goes up as the app knows it, and not at all while it doesn’t', () => {
    expect(toWire(rec({ adult: true })).adult).toBe(true);
    expect(toWire(rec({ adult: false })).adult).toBe(false);
    expect('adult' in toWire(rec())).toBe(false);
  });

  it('comes down as the server says, or stays as this browser had it till the server knows', () => {
    expect(fromWire(synced({ adult: true })).adult).toBe(true);
    expect(fromWire(synced({ adult: false }), rec({ adult: true })).adult).toBe(false);
    expect(fromWire(synced(), rec({ adult: true })).adult).toBe(true);
    expect('adult' in fromWire(synced())).toBe(false);
  });
});
