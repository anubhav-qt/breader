import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Everyone who holds or is sent something of a reader's. A new one goes here and on the page. */
const SERVICES = [
  'Supabase', 'Cloudflare', 'Microsoft Azure', 'Google Cloud', 'Amazon Web Services', 'Modal',
  'OpenAI', 'NVIDIA', 'Resend', 'Sentry', 'Google Fonts', 'AniList', 'MyAnimeList', 'MangaBaka',
];
/** Services Breader stopped using. */
const GONE = ['Render'];

const page = readFileSync(new URL('../public/privacy.html', import.meta.url), 'utf8');

describe('the privacy page', () => {
  it.each(SERVICES)('names %s', (name) => {
    expect(page).toContain(name);
  });

  it.each(GONE)('no longer names %s', (name) => {
    expect(page).not.toMatch(new RegExp(`\\b${name}\\b`));
  });

  it('says that passages of every book are sent to an AI', () => {
    expect(page).toContain('a few short passages');
  });
});
