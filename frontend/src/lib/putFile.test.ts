import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { putFile, STALL_MS, UploadError } from './putFile';

/** The browser's request, told by the test how far it is. */
class Request {
  static last: Request;
  upload = { onprogress: () => {}, onload: () => {} };
  status = 0;
  sent: unknown;
  opened: string[] = [];
  headers: Record<string, string> = {};
  aborted = false;
  onload = () => {};
  onerror = () => {};
  onabort = () => {};
  constructor() { Request.last = this; }
  open(method: string, url: string) { this.opened = [method, url]; }
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  send(body: unknown) { this.sent = body; }
  abort() {
    this.aborted = true;
    this.onabort();
  }
}

/** Resolves to what came of an upload: 'done', or its error. */
const outcome = (put: Promise<void>) => put.then(() => 'done' as const, (e: unknown) => e as UploadError);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  vi.stubGlobal('XMLHttpRequest', Request);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('putFile', () => {
  const start = () => outcome(putFile('http://storage/a', { 'content-type': 'text/plain' }, new Blob(['words'])));

  it('sends the file with its headers', async () => {
    const put = start();
    const request = Request.last;
    expect(request.opened).toEqual(['PUT', 'http://storage/a']);
    expect(request.headers).toEqual({ 'content-type': 'text/plain' });
    expect(request.sent).toBeInstanceOf(Blob);
    request.status = 200;
    request.onload();
    expect(await put).toBe('done');
    await vi.advanceTimersByTimeAsync(STALL_MS * 2);
    expect(request.aborted).toBe(false);
  });

  it('lets a slow one take as long as it needs while it moves', async () => {
    const put = start();
    const request = Request.last;
    for (let i = 0; i < 20; i += 1) {
      await vi.advanceTimersByTimeAsync(STALL_MS - 1000);
      request.upload.onprogress();
    }
    expect(request.aborted).toBe(false);
    request.status = 204;
    request.onload();
    expect(await put).toBe('done');
  });

  it('gives storage as long again to answer once the file is all there', async () => {
    const put = start();
    const request = Request.last;
    await vi.advanceTimersByTimeAsync(STALL_MS - 1000);
    request.upload.onload();
    await vi.advanceTimersByTimeAsync(STALL_MS - 1000);
    request.status = 200;
    request.onload();
    expect(await put).toBe('done');
  });

  it.each([
    ['one that never starts', () => {}],
    ['one that stops half way', (r: Request) => r.upload.onprogress()],
    ['one storage never answers', (r: Request) => r.upload.onload()],
  ])('gives up on %s', async (_what, before) => {
    const put = start();
    before(Request.last);
    await vi.advanceTimersByTimeAsync(STALL_MS);
    expect(Request.last.aborted).toBe(true);
    expect(await put).toMatchObject({ status: 0 });
  });

  it('fails when storage says no, or can’t be reached', async () => {
    const no = start();
    Request.last.status = 403;
    Request.last.onload();
    expect(await no).toBeInstanceOf(UploadError);
    expect(await no).toMatchObject({ status: 403 });
    const away = start();
    Request.last.onerror();
    expect(await away).toMatchObject({ status: 0 });
  });
});
