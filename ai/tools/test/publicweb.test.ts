import assert from 'node:assert/strict';
import type { LookupAddress, lookup } from 'node:dns';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import { fetchPublic, isPrivate, type Net } from '../publicweb.ts';

/*
 * Pages from the public internet alone. Every server here is on this machine, so the tests say
 * which of its addresses count as public: 127.0.0.1 does, unless a test says otherwise.
 */

/** A server of the test's own, on 127.0.0.1; gives its port. */
async function serve(t: TestContext, listener: RequestListener): Promise<number> {
  const server = createServer(listener);
  await new Promise<void>((up) => server.listen(0, '127.0.0.1', up));
  t.after(() => server.close());
  return (server.address() as AddressInfo).port;
}

/** Names as a test has them, each asked for giving the next of its answers. */
function names(answers: Record<string, string[][]>, refused: string[] = []): Net & { asked: string[] } {
  const asked: string[] = [];
  const look = (host: string, _options: unknown, done: (err: Error | null, found: LookupAddress[]) => void) => {
    asked.push(host);
    const left = answers[host] ?? [];
    const now = (left.length > 1 ? left.shift() : left[0]) ?? [];
    if (!now.length) return done(new Error('ENOTFOUND'), []);
    done(null, now.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
  };
  return { lookup: look as unknown as typeof lookup, refused: (a) => refused.includes(a), asked };
}

test('addresses on this machine, the local network or link-local are private', () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.10', '169.254.169.254', '0.0.0.0', '224.0.0.1', '198.18.0.1', '255.255.255.255']) {
    assert.equal(isPrivate(a), true, a);
  }
  for (const a of ['8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '192.169.0.1']) {
    assert.equal(isPrivate(a), false, a);
  }
});

test('carrier-grade NAT, which Tailscale uses, is private', () => {
  assert.equal(isPrivate('100.64.0.1'), true);
  assert.equal(isPrivate('100.127.255.254'), true);
  assert.equal(isPrivate('100.63.0.1'), false);
  assert.equal(isPrivate('100.128.0.1'), false);
});

test('IPv6: loopback, unique local, link-local and multicast are private, the rest public', () => {
  for (const a of ['::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'febf::1', 'ff02::1', 'fe80::1%eth0', '64:ff9b::7f00:1', '64:ff9b:1::1', '::7f00:1', '2002:7f00:1::', '2001:0:1::1', '2001:db8::1']) {
    assert.equal(isPrivate(a), true, a);
  }
  assert.equal(isPrivate('2001:4860:4860::8888'), false);
});

test('an IPv4 address written as IPv6 is judged as IPv4', () => {
  assert.equal(isPrivate('::ffff:127.0.0.1'), true);
  assert.equal(isPrivate('::ffff:192.168.0.1'), true);
  assert.equal(isPrivate('::ffff:7f00:1'), true);
  assert.equal(isPrivate('0:0:0:0:0:FFFF:7f00:0001'), true);
  assert.equal(isPrivate('::ffff:8.8.8.8'), false);
  assert.equal(isPrivate('::ffff:808:808'), false);
});

test('anything that isn’t an address counts as private', () => {
  assert.equal(isPrivate('localhost'), true);
  assert.equal(isPrivate(''), true);
});

test('a page comes back with its address, type and words, unpacked', async (t) => {
  const port = await serve(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
    res.end(gzipSync('<p>Ça va</p>'));
  });
  const page = await fetchPublic(`http://page.test:${port}/a`, names({ 'page.test': [['127.0.0.1']] }));
  assert.deepEqual(page, { url: `http://page.test:${port}/a`, type: 'text/html', text: '<p>Ça va</p>' });
});

test('nothing on this network is read, by number or by name, whichever way it’s written', async (t) => {
  let reached = 0;
  const port = await serve(t, (_req, res) => { reached += 1; res.end('secret'); });
  for (const host of ['127.0.0.1', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[::1]', '2130706433', '0x7f.1', 'localhost']) {
    await assert.rejects(fetchPublic(`http://${host}:${port}/`), /isn't on the public internet/, host);
  }
  assert.equal(reached, 0);
});

test('a name with one address inside among public ones is refused', async (t) => {
  const port = await serve(t, (_req, res) => { res.end('secret'); });
  const net = names({ 'mixed.test': [['127.0.0.1', '10.0.0.5']] }, ['10.0.0.5']);
  await assert.rejects(fetchPublic(`http://mixed.test:${port}/`, net), /isn't on the public internet/);
});

test('a name is looked up once, so it can’t lead elsewhere after it’s checked', async (t) => {
  const port = await serve(t, (_req, res) => { res.end('fine'); });
  const net = names({ 'turns.test': [['127.0.0.1'], ['10.0.0.5']] }, ['10.0.0.5']);
  assert.equal((await fetchPublic(`http://turns.test:${port}/`, net)).text, 'fine');
  assert.deepEqual(net.asked, ['turns.test']);
});

test('each redirect is checked, by name and by number, and only so many are followed', async (t) => {
  let to = '';
  const port = await serve(t, (req, res) => {
    if (req.url === '/end') return res.end('the end');
    res.writeHead(302, { location: to });
    res.end();
  });
  const net = names({ 'start.test': [['127.0.0.1']], 'inside.test': [['10.0.0.5']] }, ['10.0.0.5', '169.254.169.254']);
  const start = `http://start.test:${port}/`;
  to = '/end';
  assert.equal((await fetchPublic(start, net)).url, `http://start.test:${port}/end`);
  for (const inside of ['http://inside.test/', 'http://169.254.169.254/latest']) {
    to = inside;
    await assert.rejects(fetchPublic(start, net), /isn't on the public internet/, inside);
  }
  to = 'file:///etc/passwd';
  await assert.rejects(fetchPublic(start, net), /Only web pages can be read/);
  to = '/again';
  await assert.rejects(fetchPublic(start, net), /redirects too many times/);
});

test('a page is read up to 3 MB, packed or not, and no more', async (t) => {
  const port = await serve(t, (req, res) => {
    if (req.url === '/packed') {
      res.writeHead(200, { 'content-encoding': 'gzip' });
      return res.end(gzipSync(Buffer.alloc(40 * 1024 * 1024, 'x')));
    }
    const more = () => { while (!res.destroyed && res.write('x'.repeat(64 * 1024))); };
    res.on('drain', more).on('error', () => {});
    more();
  });
  const net = names({ 'big.test': [['127.0.0.1']] });
  for (const path of ['packed', 'endless']) {
    assert.equal((await fetchPublic(`http://big.test:${port}/${path}`, net)).text.length, 3 * 1024 * 1024);
  }
});

test('an address that isn’t one, a name nobody has, and an error say so', async (t) => {
  const port = await serve(t, (_req, res) => { res.writeHead(404); res.end(); });
  const net = names({ 'page.test': [['127.0.0.1']] });
  await assert.rejects(fetchPublic('not a page', net), /isn't a web address/);
  await assert.rejects(fetchPublic('ftp://page.test/', net), /Only web pages/);
  await assert.rejects(fetchPublic(`http://nobody.test:${port}/`, net), /doesn't resolve/);
  await assert.rejects(fetchPublic(`http://page.test:${port}/`, net), /page.test answered 404/);
});
