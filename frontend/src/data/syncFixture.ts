import type { Mutation, SyncedBook } from '@breader/shared/protocol';
import type { BookRecord } from '../books/types';

/*
 * For the sync tests: a pretend server holding several libraries behind one session cookie, the way
 * the real one does, and one browser's store and locks, to run the real sync.ts and useLibrary.ts on.
 */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message = code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export class OfflineError extends Error {}
export class UploadError extends Error {
  readonly status: number;
  constructor(status: number) {
    super('upload');
    this.status = status;
  }
}

interface Library {
  id: string;
  key: string;
  rev: number;
  books: Map<string, SyncedBook>;
  retired?: boolean;
}

type Body = Record<string, unknown>;

/** The server: `cookie` is the library the browser's session is on, `account` the one its login opens. */
export function makeServer() {
  const libraries = new Map<string, Library>();
  const server = {
    cookie: null as string | null,
    account: null as string | null,
    log: [] as string[],
    /** Throws in place of an answer when it gives an error. */
    fail: (() => null) as (method: string, path: string, body: Body) => Error | null,
    /** A book whose card it won't take, by id. */
    refusedCard: '',
    /** Files it says no to, by size. */
    refusedSize: -1,
    library(id: string, key: string, over: Partial<Library> = {}) {
      const lib = { id, key, rev: 0, books: new Map<string, SyncedBook>(), ...over };
      libraries.set(id, lib);
      return lib;
    },
    titles: (id: string) => [...libraries.get(id)!.books.values()].filter((b) => b.removedAt === null).map((b) => b.title),
    book: (id: string, bookId: string) => libraries.get(id)!.books.get(bookId),
    async ask(method: string, path: string, body: Body = {}): Promise<unknown> {
      server.log.push(`${method} ${path}`);
      const error = server.fail(method, path, body);
      if (error) throw error;
      const url = new URL(path, 'http://api');
      return answer(method, url, body);
    },
  };

  const info = (lib: Library) => ({ library: { id: lib.id, rev: lib.rev } });
  const byKey = (key: unknown) => {
    const lib = [...libraries.values()].find((l) => l.key === key);
    if (!lib) throw new ApiError(401, 'unknown_key');
    if (lib.retired) throw new ApiError(410, 'library_moved');
    return lib;
  };
  const signedIn = (named: unknown) => {
    const lib = server.cookie === null ? undefined : libraries.get(server.cookie);
    if (!lib) throw new ApiError(401, 'signed_out');
    if (named && named !== lib.id) throw new ApiError(409, 'other_library');
    return lib;
  };

  function answer(method: string, url: URL, body: Body): unknown {
    const what = `${method} ${url.pathname}`;
    if (what === 'POST /v1/session/key') {
      const lib = byKey(body.key);
      server.cookie = lib.id;
      return info(lib);
    }
    if (what === 'DELETE /v1/session') {
      server.cookie = null;
      return undefined;
    }
    if (what === 'POST /v1/session/account') {
      if (server.account === null) throw new ApiError(401, 'logged_out');
      const lib = libraries.get(server.account)!;
      const here = server.cookie === null ? undefined : libraries.get(server.cookie);
      if (here && here !== lib && here.books.size && body.claim === undefined) return { outcome: 'choose', books: here.books.size };
      if (here && here !== lib && body.claim) {
        for (const [id, b] of here.books) lib.books.set(id, b);
        lib.rev += 1;
        here.retired = true;
      }
      server.cookie = lib.id;
      return { outcome: 'opened', key: null, ...info(lib) };
    }
    if (what === 'POST /v1/sync/push') return push(signedIn(body.libraryId), body.mutations as Mutation[]);
    if (what === 'GET /v1/sync/pull') {
      const lib = signedIn(url.searchParams.get('library'));
      return { rev: lib.rev, books: [...lib.books.values()], reads: [], settings: null, lapsed: [] };
    }
    if (what === 'POST /v1/uploads') {
      const lib = signedIn(body.libraryId);
      if (body.size === server.refusedSize) throw new ApiError(400, 'too_big', 'That file is too big.');
      const id = `${lib.id}-file-${body.size}`;
      return { fileId: id, status: 'upload', upload: { url: `http://storage/${body.size}`, headers: {} } };
    }
    if (url.pathname.endsWith('/complete')) return {};
    throw new Error(`not made up: ${what}`);
  }

  function push(lib: Library, mutations: Mutation[]) {
    lib.rev += 1;
    const rejected: Array<{ id: number; code: string; message: string }> = [];
    for (const m of mutations) {
      if (m.type === 'book.put' && m.book.id === server.refusedCard) {
        rejected.push({ id: m.id, code: 'bad_change', message: 'no' });
        continue;
      }
      if (m.type === 'book.files' && !lib.books.has(m.bookId)) continue;
      if (m.type === 'book.put') {
        const had = lib.books.get(m.book.id);
        lib.books.set(m.book.id, { ...m.book, edit: had?.edit ?? {}, removedAt: had?.removedAt ?? null });
      }
      if (m.type === 'book.files') lib.books.set(m.bookId, { ...lib.books.get(m.bookId)!, fileId: m.fileId });
      if (m.type === 'book.restore') lib.books.set(m.bookId, { ...lib.books.get(m.bookId)!, removedAt: null });
      if (m.type === 'edit.put') lib.books.set(m.bookId, { ...lib.books.get(m.bookId)!, edit: m.edit });
    }
    return { rev: lib.rev, lastMutationId: Math.max(...mutations.map((m) => m.id)), rejected };
  }

  return server;
}

/** Web Locks by name, for one browser. */
export function makeLocks() {
  const queues = new Map<string, Promise<unknown>>();
  const locked = (name: string) => <T>(fn: () => Promise<T>): Promise<T> => {
    const run = (queues.get(name) ?? Promise.resolve()).then(fn, fn);
    queues.set(name, run.catch(() => {}));
    return run;
  };
  return { withData: locked('data'), withSync: locked('sync'), tell: () => {}, onNews: () => () => {} };
}

export const storeOver = (disk: Map<string, unknown>) => ({
  get: async (k: string) => disk.get(k),
  find: async (k: string) => disk.get(k),
  set: async (k: string, v: unknown) => { disk.set(k, v); return true; },
  save: async (entries: Record<string, unknown>) => { for (const [k, v] of Object.entries(entries)) disk.set(k, v); },
  wasCleared: () => false,
  del: async (k: string) => { disk.delete(k); },
});

/** One of the reader's own books. */
export const fileBook = (id: string, title: string, over: Partial<BookRecord> = {}): BookRecord => ({
  id, title, author: '', format: 'TXT', source: 'file', shared: false, addedAt: 1, words: 10, color: 'rose', progress: 0, line: '', lastOpened: 1, ...over,
});
