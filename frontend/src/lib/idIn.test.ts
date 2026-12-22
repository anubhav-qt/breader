import { describe, expect, it } from 'vitest';
import { idIn } from './idIn';

const READ = /^#\/read\/(.+)$/;

describe('the id in an address', () => {
  it('comes back as it was before it was encoded', () => {
    expect(idIn('#/read/b1', READ)).toBe('b1');
    expect(idIn(`#/read/${encodeURIComponent('sw:12:/manga/été 100%')}`, READ)).toBe('sw:12:/manga/été 100%');
  });

  it('is none in an address of another shape', () => {
    expect(idIn('', READ)).toBeNull();
    expect(idIn('#/read/', READ)).toBeNull();
    expect(idIn('#/manga/b1', READ)).toBeNull();
  });

  it('is none in a broken or cut-off address, and never throws', () => {
    expect(idIn('#/read/%', READ)).toBeNull();
    expect(idIn('#/read/b1%2', READ)).toBeNull();
    expect(idIn('#/read/%E0%A4%A', READ)).toBeNull();
    expect(idIn('#/read/%zz', READ)).toBeNull();
  });
});
