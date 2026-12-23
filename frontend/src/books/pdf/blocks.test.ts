import { describe, expect, it } from 'vitest';
import { blocksFrom } from './blocks';
import { pageOf, set } from './typeset';

/** What's left of a scanned page of these lines, each on its own. */
const scanned = (lines: string[]) => blocksFrom([pageOf(set(lines, { leading: 40 }), { scanned: true })]).blocks.map((b) => b.text);

describe('a scan’s words', () => {
  it('are kept though they’re few and said once, as a letter’s are', () => {
    const letter = ['ACME SUPPLY COMPANY', '4 May 1998', 'Dear Mrs. Bennet,', 'Your order shipped Monday.', 'Total due: $45.00', 'John O’Neil-Smith', 'Grüße, Zoë'];
    expect(scanned(letter)).toEqual(letter);
  });

  it('are left out when they’re specks and pictures read as letters', () => {
    expect(scanned(['The lamp was lit.', '(J^r', '3TJ?VJ', '~ . |', 'iI1 |l~'])).toEqual(['The lamp was lit.']);
  });
});
