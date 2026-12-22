import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { STORE_LIMITS } from '../src/lib/storeLimits.ts';
import { makeBucket } from '../src/lib/bucket.ts';
import { makeStorage } from '../src/lib/storage.ts';
import { env } from './helpers.ts';

// The same limits, shorter: a store silent for this long is given up on.
vi.mock('../src/lib/storeLimits.ts', () => ({ STORE_LIMITS: { connectionTimeout: 300, socketTimeout: 400 }, STORE_QUICK_MS: 600 }));

const PIECE = Buffer.alloc(1000, 'a');
/** What the store does with each ask, by the file's name. */
let asks: string[] = [];
const store = http.createServer((req, res) => {
  const name = req.url!.split('?')[0]!.split('/').pop()!;
  asks.push(name);
  if (name === 'never') return;
  res.writeHead(200, { 'content-length': PIECE.length * 8 });
  if (name === 'stalls') {
    res.write(PIECE);
    return;
  }
  // Slow, and never silent for long: 8 pieces in 1.6 s.
  let sent = 0;
  const next = setInterval(() => {
    res.write(PIECE);
    sent++;
    if (sent === 8) {
      clearInterval(next);
      res.end();
    }
  }, 200);
});

beforeAll(() => new Promise<void>((ok) => store.listen(0, '127.0.0.1', ok)));
afterAll(() => {
  store.closeAllConnections();
  store.close();
});

const at = () => `http://127.0.0.1:${(store.address() as AddressInfo).port}`;
const storage = () => makeStorage({ ...env, S3_ENDPOINT: at() });

async function failsWithin(ms: number, what: Promise<unknown>) {
  const from = Date.now();
  await expect(what).rejects.toThrow();
  expect(Date.now() - from).toBeLessThan(ms);
}

it('gives up on a store that never answers, after 3 asks', async () => {
  asks = [];
  await failsWithin(3000, storage().read('never'));
  expect(asks).toEqual(['never', 'never', 'never']);
});

it('answers sooner whether a file is there, as a reader may be waiting', async () => {
  await failsWithin(900, storage().head('never'));
});

it('gives up on a file that stops part way', async () => {
  await failsWithin(3000, storage().read('stalls'));
  const stream = await storage().get('stalls');
  await failsWithin(3000, (async () => { for await (const _ of stream); })());
});

it('takes a slow one as long as it keeps coming', async () => {
  expect((await storage().read('slow'))!.length).toBe(PIECE.length * 8);
});

it('holds the storage pool’s buckets to the same', async () => {
  const bucket = makeBucket({ endpoint: at(), region: 'auto', bucket: 'b', keyId: 'k', secret: 's', pathStyle: true });
  await failsWithin(3000, bucket.get('never'));
});

it('waits a minute of silence in production', async () => {
  const real = await vi.importActual<{ STORE_LIMITS: typeof STORE_LIMITS }>('../src/lib/storeLimits.ts');
  expect(real.STORE_LIMITS).toEqual({ connectionTimeout: 5000, socketTimeout: 60_000 });
});
