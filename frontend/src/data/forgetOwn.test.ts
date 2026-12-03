import { describe, expect, it, vi } from 'vitest';

/*
 * A library opened under Shared that later becomes the reader's own (its key opened as their own,
 * or their account's) leaves the list of others', so it isn't shown twice.
 */

const written: Record<string, unknown> = {};

vi.mock('../lib/api', () => ({
  ApiError: class ApiError extends Error {},
  api: {
    get: async (path: string) => { throw new Error(`unexpected get ${path}`); },
    post: async (path: string, body: { key?: string }) => {
      if (path === '/v1/shared/open' && body.key === 'BRDR-BBBB') return { token: 'blib.sig1', name: null, own: false };
      if (path === '/v1/shared/open') return { token: 'clib.sig2', name: null, own: false };
      if (path === '/v1/shared/books') return { books: [], name: null, public: false, access: 'key', mayPublish: false, mayName: false };
      throw new Error(`unexpected post ${path}`);
    },
  },
}));
vi.mock('../lib/store', () => ({ store: { get: async () => undefined, set: async () => {} } }));
vi.mock('./sync', () => ({ signedIn: <T>(fn: () => Promise<T>) => fn() }));
vi.mock('../features/reader/settings', () => ({
  readSetting: (name: string) => written[name],
  writeSetting: (name: string, value: unknown) => { written[name] = value; },
}));

const shelf = await import('./shelf');

const tokens = () => shelf.sharedNow().saved.map((l) => l.token);

describe('forgetOwn', () => {
  it('takes the reader’s own library off the list and keeps the others', async () => {
    await shelf.addLibrary('BRDR-BBBB');
    await shelf.addLibrary('BRDR-CCCC');
    expect(tokens()).toEqual(['blib.sig1', 'clib.sig2']);

    shelf.forgetOwn('blib');
    expect(tokens()).toEqual(['clib.sig2']);
    expect((written.sharedLibraries as Array<{ token: string }>).map((l) => l.token)).toEqual(['clib.sig2']);
  });

  it('shows another library when the one showing was the reader’s own', async () => {
    await shelf.addLibrary('BRDR-BBBB');
    expect(shelf.sharedNow().showing).toBe('blib.sig1');

    shelf.forgetOwn('blib');
    expect(shelf.sharedNow().showing).not.toBe('blib.sig1');
  });

  it('changes nothing when the reader’s own library isn’t on the list', () => {
    const before = tokens();
    shelf.forgetOwn('otherlib');
    expect(tokens()).toEqual(before);
  });
});
