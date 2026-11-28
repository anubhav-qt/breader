import { describe, expect, it, vi } from 'vitest';
import type { SyncedBook } from '@breader/shared/protocol';
import type { BookRecord } from '../books/types';
import { editFromWire, fromWire, toWire } from './sync';
import { mergePull, withReading } from './useLibrary';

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

describe('the reader’s own 18+ mark', () => {
  it('comes down as said, false too, and not at all when there is none', () => {
    expect(editFromWire({ adult: true })?.adult).toBe(true);
    expect(editFromWire({ adult: false })?.adult).toBe(false);
    expect(editFromWire({ adult: null })).toBeNull();
    expect(editFromWire({})).toBeNull();
  });

  it('goes over the one the book has, either way', () => {
    expect(withReading(rec({ adult: false }), {}, {}, { b1: { adult: true } }).adult).toBe(true);
    expect(withReading(rec({ adult: true }), {}, {}, { b1: { adult: false } }).adult).toBe(false);
    expect(withReading(rec({ adult: true }), {}, {}, {}).adult).toBe(true);
    expect('adult' in withReading(rec(), {}, {}, {})).toBe(false);
  });
});

describe('a pull merged with the reader’s own 18+ mark', () => {
  const data = { records: [rec()], reads: {}, edits: {}, key: 'k' };
  const pull = (edit: SyncedBook['edit']) => ({ rev: 2, books: [synced({ edit, removedAt: null })], reads: [], settings: null });

  it('keeps a mark of false, which says it isn’t 18+', () => {
    expect(mergePull(data, pull({ adult: false }), []).next.edits.b1).toEqual({ adult: false });
  });

  it('keeps the mark this browser hasn’t sent yet over the server’s', () => {
    const pending = [{ id: 1, type: 'edit.put' as const, bookId: 'b1', edit: { adult: false } }];
    expect(mergePull(data, pull({ adult: true }), pending).next.edits.b1).toEqual({ adult: false });
    const cleared = [{ id: 1, type: 'edit.put' as const, bookId: 'b1', edit: { adult: null } }];
    expect(mergePull(data, pull({ adult: true }), cleared).next.edits.b1).toBeUndefined();
  });

  it('still drops a switch that is off', () => {
    expect(mergePull(data, pull({ favorite: false, ai: false }), []).next.edits.b1).toBeUndefined();
  });
});
