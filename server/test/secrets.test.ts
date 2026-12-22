import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { loadEnv } from '../src/env.ts';
import { sendMail } from '../src/lib/mail.ts';
import { log } from '../src/log.ts';

const devEnv = readFileSync(new URL('../../infra/dev.env', import.meta.url), 'utf8');
const devValue = (name: string) => new RegExp(`^${name}=(.+)$`, 'm').exec(devEnv)![1]!;

const production = {
  NODE_ENV: 'production',
  PRIMARY_URL: 'postgres://x',
  KEY_PEPPER: 'k'.repeat(40),
  SESSION_SECRET: 's'.repeat(40),
  ADMIN_TOKEN: 'a'.repeat(40),
  S3_ENDPOINT: 'http://s3',
  S3_BUCKET: 'b',
  S3_ACCESS_KEY_ID: 'i',
  S3_SECRET_ACCESS_KEY: 's',
};

afterEach(() => vi.restoreAllMocks());

it.each(['KEY_PEPPER', 'SESSION_SECRET', 'ADMIN_TOKEN'])('never starts in production with the public %s', (name) => {
  expect(() => loadEnv({ ...production, [name]: devValue(name) })).toThrow(`${name} is the one in infra/dev.env`);
});

it('starts with secrets of its own, and with the public ones in development', () => {
  expect(loadEnv(production).NODE_ENV).toBe('production');
  const env = loadEnv({ ...production, NODE_ENV: 'development', KEY_PEPPER: devValue('KEY_PEPPER') });
  expect(env.NODE_ENV).toBe('development');
});

const mail = {
  to: 'reader@example.invalid',
  subject: 'Reset your password',
  lines: ['Hello'],
  link: { label: 'Reset', url: 'https://example.invalid/reset?token=secret' },
};

it('logs an email that has no way out with its link in development, and without it in production', async () => {
  const said: string[] = [];
  const note = (...args: unknown[]) => void said.push(JSON.stringify(args));
  vi.spyOn(log, 'info').mockImplementation(note);
  vi.spyOn(log, 'error').mockImplementation(note);

  await sendMail(loadEnv(production), mail);
  expect(said).toHaveLength(1);
  expect(said[0]).not.toContain('token=secret');
  expect(said[0]).not.toContain('reader@');

  await sendMail(loadEnv({ ...production, NODE_ENV: 'development' }), mail);
  expect(said[1]).toContain('token=secret');
});
