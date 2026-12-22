import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

/*
 * Pages from the public internet alone. A model picks the addresses, off pages anyone may have
 * written, and the worker sits next to the proxy, the database and the API: none of them may be
 * reached this way. The address a name leads to is checked as the connection is made, and that
 * same address is the one connected to, so a name can't lead elsewhere after it's checked. Each
 * redirect is checked the same way.
 */

const PAGE_TIMEOUT_MS = 20_000;
const PAGE_BYTES = 3 * 1024 * 1024;
const REDIRECTS = 5;

const INSIDE = new BlockList();
/** This network, this machine, private, carrier-grade NAT (Tailscale's too), link-local (a cloud's own data), tests and examples, multicast and the rest. */
const INSIDE_4: Array<[string, number]> = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
];
for (const [net, bits] of INSIDE_4) INSIDE.addSubnet(net, bits, 'ipv4');
/** The public internet, in IPv6. */
const PUBLIC_6 = new BlockList();
PUBLIC_6.addSubnet('2000::', 3, 'ipv6');
/** Parts of it that aren't, or that carry an IPv4 address inside: Teredo, examples, 6to4. */
const INSIDE_6: Array<[string, number]> = [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]];
for (const [net, bits] of INSIDE_6) INSIDE.addSubnet(net, bits, 'ipv6');

/** The IPv4 address written as an IPv6 one (::ffff:0:0/96), however it's spelled; null for any other. */
function ipv4Inside(address: string): string | null {
  // URL writes an IPv6 address one way only, its last two groups in hex.
  const short = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const m = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(short);
  if (!m) return null;
  const [high, low] = [parseInt(m[1], 16), parseInt(m[2], 16)];
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

/** True for an address that isn't on the public internet: this machine, the local network, link-local, and anything that's no address. */
export function isPrivate(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) return INSIDE.check(address, 'ipv4');
  // A zone (fe80::1%eth0) is of a local network.
  if (kind !== 6 || address.includes('%')) return true;
  const inside = ipv4Inside(address);
  if (inside) return INSIDE.check(inside, 'ipv4');
  return !PUBLIC_6.check(address, 'ipv6') || INSIDE.check(address, 'ipv6');
}

/** How a name is looked up, and which addresses are refused. Tests put their own in. */
export interface Net {
  lookup: typeof dnsLookup;
  refused: (address: string) => boolean;
}
const REAL: Net = { lookup: dnsLookup, refused: isPrivate };

const notPublic = (host: string) => new Error(`${host} isn't on the public internet, so it can't be read.`);

/** The lookup a connection is made by: every address the name leads to must be public. */
function checkedLookup(net: Net): LookupFunction {
  return (host, options, done) => {
    net.lookup(host, { ...options, all: true }, (err, found: LookupAddress[]) => {
      if (err || !found.length) return done(new Error(`${host} doesn't resolve: check the address.`), '', 0);
      if (found.some((f) => net.refused(f.address))) return done(notPublic(host), '', 0);
      if (options.all) done(null, found);
      else done(null, found[0].address, found[0].family);
    });
  };
}

function ask(url: URL, net: Net, signal: AbortSignal): Promise<IncomingMessage> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`Only web pages can be read, not ${url.protocol} addresses.`);
  // An address written as numbers is never looked up.
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && net.refused(host)) throw notPublic(url.hostname);
  const get = url.protocol === 'https:' ? httpsGet : httpGet;
  const headers = { 'user-agent': 'Mozilla/5.0 (compatible; Breader/1.0)', accept: 'text/html,text/plain;q=0.9,*/*;q=0.5', 'accept-encoding': 'gzip, deflate, br' };
  return new Promise((resolve, reject) => {
    get(url, { headers, lookup: checkedLookup(net), signal, agent: false }, resolve).on('error', reject);
  });
}

function unpacked(res: IncomingMessage): Readable {
  switch (res.headers['content-encoding']) {
    case 'gzip': return res.pipe(createGunzip());
    case 'deflate': return res.pipe(createInflate());
    case 'br': return res.pipe(createBrotliDecompress());
    default: return res;
  }
}

/** The body, up to the cap. */
async function bodyOf(res: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of unpacked(res)) {
      chunks.push(chunk as Buffer);
      size += (chunk as Buffer).length;
      if (size >= PAGE_BYTES) break;
    }
  } finally {
    res.destroy();
  }
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, PAGE_BYTES));
}

/** Fetches a public page, and those it redirects to, within PAGE_TIMEOUT_MS in all. */
export async function fetchPublic(address: string, net = REAL): Promise<{ url: string; type: string; text: string }> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new Error(`${address} isn't a web address.`);
  }
  const signal = AbortSignal.timeout(PAGE_TIMEOUT_MS);
  for (let hop = 0; hop <= REDIRECTS; hop++) {
    const res = await ask(url, net, signal);
    const status = res.statusCode ?? 0;
    const next = res.headers.location;
    if (status >= 300 && status < 400 && next) {
      res.destroy();
      url = new URL(next, url);
      continue;
    }
    if (status < 200 || status >= 300) {
      res.destroy();
      throw new Error(`${url.hostname} answered ${status}: try another source.`);
    }
    return { url: url.href, type: res.headers['content-type'] ?? '', text: await bodyOf(res) };
  }
  throw new Error(`${address} redirects too many times: try another source.`);
}
