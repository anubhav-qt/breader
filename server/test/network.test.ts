import { describe, expect, it } from 'vitest';
import { networkOf } from '../src/lib/network.ts';

const mark = (ip: string) => networkOf(ip, 'a-pepper');

describe('the network an address is on', () => {
  it('is one for a whole IPv4 block, and another for the next', () => {
    expect(mark('203.0.113.7')).toBe(mark('203.0.113.250'));
    expect(mark('203.0.113.7')).not.toBe(mark('203.0.114.7'));
    expect(mark('::ffff:203.0.113.7')).toBe(mark('203.0.113.7'));
  });

  it('is one for all an IPv6 customer may be given, however it’s written', () => {
    expect(mark('2001:db8:12::1')).toBe(mark('2001:0DB8:0012:ffff:1:2:3:4'));
    expect(mark('2001:db8::1')).toBe(mark('2001:db8:0:5::9'));
    expect(mark('2001:db8:12::1')).not.toBe(mark('2001:db8:13::1'));
  });

  it('says its kind and never the address, and nothing when there is none', () => {
    expect(mark('203.0.113.7')).toMatch(/^4:/);
    expect(mark('2001:db8::1')).toMatch(/^6:/);
    expect(mark('203.0.113.7')).not.toContain('203');
    expect(networkOf('203.0.113.7', 'another')).not.toBe(mark('203.0.113.7'));
    expect(mark('unknown')).toBeNull();
    expect(mark('')).toBeNull();
  });
});
