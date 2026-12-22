import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TLSSocket } from 'node:tls';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { makePool } from '../src/db/client.ts';
import { databaseTls, trustNow, type Trust } from '../src/db/tls.ts';
import { primaryToolUrl } from '../src/jobs/pgTools.ts';

const SUPABASE = 'postgres://postgres.ref:p%40ss@aws-0-ap-south-1.pooler.supabase.com:6543/postgres';
const dir = mkdtempSync(join(tmpdir(), 'breader-tls-'));
const at = (name: string) => join(dir, name);
const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });

/** An authority, and a certificate it signs for a server of this name. */
function makeAuthority(name: string, host: string) {
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.crt`, '-days', '2', '-subj', `/CN=${name}`);
  openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}-db.key`, '-out', `${name}-db.csr`, '-subj', '/CN=db');
  writeFileSync(at(`${name}.ext`), `subjectAltName=DNS:${host}\n`);
  openssl('x509', '-req', '-in', `${name}-db.csr`, '-CA', `${name}.crt`, '-CAkey', `${name}.key`, '-set_serial', '1', '-days', '2', '-extfile', `${name}.ext`, '-out', `${name}-db.crt`);
}

/** A database as far as its TLS goes: whoever gets past that is told "reached". */
async function database(certificate: string): Promise<Server> {
  const server = createServer((raw) => {
    raw.on('error', () => {});
    raw.once('data', () => {
      raw.write('S');
      const secure = new TLSSocket(raw, { isServer: true, key: readFileSync(at(`${certificate}.key`)), cert: readFileSync(at(`${certificate}.crt`)) });
      secure.on('error', () => {});
      secure.once('data', () => {
        const said = Buffer.from('SFATAL\0C28000\0Mreached\0\0');
        const length = Buffer.alloc(4);
        length.writeInt32BE(said.length + 4);
        secure.end(Buffer.concat([Buffer.from('E'), length, said]));
      });
    });
  });
  await new Promise<void>((up) => server.listen(0, '127.0.0.1', up));
  return server;
}

describe('a connection to a database', () => {
  const servers: Server[] = [];
  const trust = (file: string | null): Trust => ({ file, vouchesFor: (host) => host === 'localhost' });

  beforeAll(() => {
    makeAuthority('ours', 'localhost');
    makeAuthority('theirs', 'localhost');
    makeAuthority('misnamed', 'elsewhere.test');
  });
  afterAll(() => servers.forEach((s) => s.close()));

  /** What a connection to a server with this certificate ends in. */
  async function said(certificate: string, trusted: Trust): Promise<string> {
    const server = await database(certificate);
    servers.push(server);
    const url = `postgres://x:x@localhost:${(server.address() as AddressInfo).port}/x`;
    const client = new pg.Client({ connectionString: url, ssl: databaseTls(url, true, trusted) });
    client.on('error', () => {});
    return client.connect().then(() => 'connected', (e: Error) => e.message);
  }

  it('is only made to the server its authority vouches for, by its name', async () => {
    expect(await said('ours-db', trust(at('ours.crt')))).toBe('reached');
    expect(await said('theirs-db', trust(at('ours.crt')))).toMatch(/certificate|self.signed/i);
    expect(await said('misnamed-db', trust(at('misnamed.crt')))).toMatch(/altnames/);
  });

  it('is still made, encrypted, with no authority here to ask', async () => {
    expect(await said('theirs-db', trust(null))).toBe('reached');
    expect(await said('theirs-db', { file: at('ours.crt'), vouchesFor: () => false })).toBe('reached');
  });
});

describe('what a server trusts', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is Supabase’s own authority, for Supabase’s own addresses, everywhere it’s connected to', () => {
    vi.stubEnv('DATABASE_CA_FILE', at('ours.crt'));
    const checked = { ca: readFileSync(at('ours.crt'), 'utf8'), rejectUnauthorized: true };
    expect(makePool(SUPABASE, { ssl: true, name: 'test' }).options.ssl).toEqual(checked);
    expect(databaseTls('postgres://x@db.ref.supabase.co/x', true)).toEqual(checked);
    expect(databaseTls('postgres://x@notsupabase.com/x', true)).toEqual({ rejectUnauthorized: false });
    expect(databaseTls(SUPABASE, false)).toBeUndefined();

    const tool = new URL(primaryToolUrl({ PRIMARY_URL: SUPABASE, PRIMARY_SSL: 'require' }));
    expect(tool.searchParams.get('sslmode')).toBe('verify-full');
    expect(tool.searchParams.get('sslrootcert')).toBe(at('ours.crt'));
  });

  it('never goes on unchecked when the file it’s told to use isn’t there', () => {
    vi.stubEnv('DATABASE_CA_FILE', at('gone.crt'));
    expect(() => databaseTls(SUPABASE, true)).toThrow(/ENOENT/);
  });

  it('is nothing while the certificate isn’t here', () => {
    vi.stubEnv('DATABASE_CA_FILE', undefined);
    expect(databaseTls(SUPABASE, true, { ...trustNow({}), file: null })).toEqual({ rejectUnauthorized: false });
  });
});
