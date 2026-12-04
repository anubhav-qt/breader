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

describe('where a series is on the reader’s list, synced', () => {
  it('goes up only when it changed, and null takes it off', () => {
    expect(editToWire({ status: 'reading' })).toEqual({ status: 'reading' });
    expect(editToWire({ status: undefined })).toEqual({ status: null });
    expect('status' in editToWire({ title: 'x' })).toBe(false);
  });

  it('comes down as the server says, and not at all when there is none', () => {
    expect(editFromWire({ status: 'paused' })?.status).toBe('paused');
    expect(editFromWire({ status: null })).toBeNull();
  });

  it('keeps the status this browser hasn’t sent yet over the server’s', () => {
    const data = { records: [rec], reads: {}, edits: {}, key: 'k' };
    const pull = { rev: 2, books: [synced({ status: 'completed' })], reads: [], settings: null };
    expect(mergePull(data, pull, []).next.edits.b1).toEqual({ status: 'completed' });
    const pending = [{ id: 1, type: 'edit.put' as const, bookId: 'b1', edit: { status: 'dropped' as const } }];
    expect(mergePull(data, pull, pending).next.edits.b1).toEqual({ status: 'dropped' });
  });
});
