import { describe, expect, it } from 'vitest';
import { mangaCacheMb, type Env } from '../src/env.ts';

const thinkPad = { ROLE: 'laptop', MACHINE: 'laptop', NODE_ENV: 'production' } as Env;

describe('mangaCacheMb', () => {
  it('keeps 150 GB of pages on the ThinkPad', () => {
    expect(mangaCacheMb(thinkPad)).toBe(150 * 1024);
  });

  it('keeps 2 GB anywhere else', () => {
    expect(mangaCacheMb({ ...thinkPad, ROLE: 'fallback' } as Env)).toBe(2048);
    expect(mangaCacheMb({ ...thinkPad, NODE_ENV: 'development' } as Env)).toBe(2048);
  });

  it('takes MANGA_CACHE_MB over either', () => {
    expect(mangaCacheMb({ ...thinkPad, MANGA_CACHE_MB: 500 } as Env)).toBe(500);
  });
});
