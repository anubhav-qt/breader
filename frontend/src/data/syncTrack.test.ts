import { describe, expect, it, vi } from 'vitest';
import type { SyncedBook } from '@breader/shared/protocol';
import type { BookRecord } from '../books/types';
import { editFromWire, toWire } from './sync';
import { editToWire, mergePull } from './useLibrary';

vi.mock('../lib/api', () => ({ api: { onVia: () => {} }, ApiError: class ApiError extends Error {}, OfflineError: class OfflineError extends Error {} }));
vi.mock('../lib/store', () => ({ store: { get: async () => undefined, set: async () => {} }, readLocal: () => undefined }));
vi.mock('./shelf', () => ({ tokenForFile: () => null }));

const rec: BookRecord = {
  id: 'b1', title: 'A series', author: '', format: 'CBZ', source: 'remote', url: 'mangadex:12345678-1234-1234-1234-123456789012',
  shared: false, addedAt: 1, words: 0, color: 'rose', progress: 0, line: '', lastOpened: 1,
};
const synced = (edit: SyncedBook['edit']) => ({ ...toWire(rec), edit, removedAt: null }) as SyncedBook;

describe('a series kept off the reader’s trackers, synced', () => {
  it('goes up as false when kept off, and null when sent again', () => {
    expect(editToWire({ track: false })).toEqual({ track: false });
    expect(editToWire({ track: undefined })).toEqual({ track: null });
    expect(editToWire({ track: true })).toEqual({ track: null });
    expect('track' in editToWire({ title: 'x' })).toBe(false);
  });

  it('comes down only when kept off', () => {
    expect(editFromWire({ track: false })?.track).toBe(false);
    expect(editFromWire({ track: null })).toBeNull();
    expect(editFromWire({ track: true })).toBeNull();
  });

  it('keeps a series kept off, and what this browser hasn’t sent yet over the server’s', () => {
    const data = { records: [rec], reads: {}, edits: {}, key: 'k' };
    const pull = { rev: 2, books: [synced({ track: false })], reads: [], settings: null };
    expect(mergePull(data, pull, []).next.edits.b1).toEqual({ track: false });
    const pending = [{ id: 1, type: 'edit.put' as const, bookId: 'b1', edit: { track: null } }];
    expect(mergePull(data, pull, pending).next.edits.b1).toBeUndefined();
  });
});
