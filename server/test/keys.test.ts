import { describe, expect, it, vi } from 'vitest';
import { browser } from './helpers.ts';

// Account emails go nowhere in tests.
vi.mock('../src/lib/mail.ts', () => ({ sendMail: async () => {} }));

type B = ReturnType<typeof browser>;
const email = () => `keys-${Math.random().toString(36).slice(2, 10)}@example.com`;
const PASSWORD = 'correct horse battery';

async function signUp(b: B, address = email()) {
  const r = await b.post('/v1/auth/sign-up/email', { email: address, password: PASSWORD, name: address.split('@')[0] });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return address;
}

describe('keyboard shortcuts for an account', () => {
  it('needs a login', async () => {
    const b = browser();
    expect((await b.get('/v1/account/keys')).status).toBe(401);
    expect((await b.post('/v1/account/keys', { keys: {} })).status).toBe(401);
  });

  it('has none until saved, then gives them to every device logged in to it', async () => {
    const phone = browser();
    const address = await signUp(phone);
    expect((await phone.get('/v1/account/keys')).body).toEqual({ keys: null });

    const keys = { full: [], nextPage: ['ArrowRight', 'PageDown', ' ', 'f'] };
    expect((await phone.post('/v1/account/keys', { keys })).status).toBe(200);

    const laptop = browser();
    const r = await laptop.post('/v1/auth/sign-in/email', { email: address, password: PASSWORD });
    expect(r.status).toBe(200);
    expect((await laptop.get('/v1/account/keys')).body).toEqual({ keys });
  });

  it('keeps the last saved, defaults too', async () => {
    const b = browser();
    await signUp(b);
    await b.post('/v1/account/keys', { keys: { mute: ['n'] } });
    await b.post('/v1/account/keys', { keys: {} });
    expect((await b.get('/v1/account/keys')).body).toEqual({ keys: {} });
  });

  it('keeps each account’s own', async () => {
    const a = browser();
    const b = browser();
    await signUp(a);
    await signUp(b);
    await a.post('/v1/account/keys', { keys: { mute: ['n'] } });
    expect((await b.get('/v1/account/keys')).body).toEqual({ keys: null });
  });

  it('refuses anything but actions and their keys', async () => {
    const b = browser();
    await signUp(b);
    expect((await b.post('/v1/account/keys', { keys: { mute: 'n' } })).status).toBe(400);
    expect((await b.post('/v1/account/keys', { keys: { mute: [''] } })).status).toBe(400);
    expect((await b.post('/v1/account/keys', {})).status).toBe(400);
    expect((await b.post('/v1/account/keys', { keys: { mute: ['x'.repeat(40_000)] } })).status).toBe(400);
  });
});
