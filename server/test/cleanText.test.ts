import { describe, expect, it } from 'vitest';
import { cleanText, parseClean } from '../src/lib/cleanText.ts';
import { browser, env, registered } from './helpers.ts';

/*
 * What browsers send is always taken by Postgres, even with half an emoji or a \u0000 in it, as a
 * text cut in the middle of an emoji has (lib/cleanText.ts, readJson in lib/errors.ts).
 */

describe('JSON a browser sent', () => {
  it('keeps whole emoji, however they’re written, and backslashes as they were', () => {
    expect(parseClean('{"a":"😀 \\ud83d\\ude00","b":[1,null,true],"c":"C:\\\\u0000"}')).toEqual({ a: '😀 😀', b: [1, null, true], c: 'C:\\u0000' });
  });

  it('cleans each string and key, however deep', () => {
    const cut = { ['k\ud83d']: [{ line: 'end \ud83d' }, '\ude00 start', 'a\u0000b'] };
    expect(parseClean(JSON.stringify(cut))).toEqual({ ['k\ufffd']: [{ line: 'end \ufffd' }, '\ufffd start', 'ab'] });
    expect(parseClean('"\\uD83D"')).toBe('\ufffd');
  });

  it('turns away what isn’t JSON', () => {
    expect(() => parseClean('{"a":')).toThrow();
  });

  it('leaves clean text as it is', () => {
    expect(cleanText('Čas 😀 時')).toBe('Čas 😀 時');
  });
});

describe('half an emoji sent to other routes', () => {
  const cut = `${Math.random().toString(36).slice(2, 10)} \ud83d`;
  const kept = cut.replace('\ud83d', '\ufffd');

  it('is taken in feedback', async () => {
    expect((await browser().post('/v1/feedback', { kind: 'feedback', body: `${cut}\u0000` })).status).toBe(201);
    const { body } = await browser().get('/admin/feedback', { authorization: `Bearer ${env.ADMIN_TOKEN}` });
    expect(body.items.map((f: { body: string }) => f.body)).toContain(kept);
  });

  it('is taken in a shared library’s name', async () => {
    const { b } = await registered();
    const made = await b.post('/v1/shared/create', { name: cut });
    expect(made.body).toMatchObject({ name: kept });
    const named = await b.post('/v1/shared/name', { token: made.body.token, name: `New ${cut}` });
    expect(named.body).toEqual({ name: `New ${kept}` });
  });
});
