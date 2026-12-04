import { describe, expect, it } from 'vitest';
import { endWords, nameError } from './words';

describe('a user name as it’s typed', () => {
  it('says nothing while it’s empty, fine, or only one letter so far', () => {
    expect(nameError('')).toBeNull();
    expect(nameError('   ')).toBeNull();
    expect(nameError('a')).toBeNull();
    expect(nameError('Reader_1')).toBeNull();
    expect(nameError('  some-one  ')).toBeNull();
    expect(nameError('a'.repeat(20))).toBeNull();
  });

  it('says what’s wrong with odd letters, spaces inside, or one too long', () => {
    expect(nameError('@')).toBe('A user name has only letters, numbers, _ and -.');
    expect(nameError('two words')).toBe('A user name has only letters, numbers, _ and -.');
    expect(nameError('anilist.co/user/x')).toBe('A user name has only letters, numbers, _ and -.');
    expect(nameError('ünïcode')).toBe('A user name has only letters, numbers, _ and -.');
    expect(nameError('a'.repeat(21))).toBe('Too long for a user name.');
  });
});

describe('what an import says at its end', () => {
  it('says nothing when every series went in surely', () => {
    expect(endWords(0, 0)).toBeNull();
  });

  it('counts those to check and those not found', () => {
    expect(endWords(3, 0)).toBe('3 to check');
    expect(endWords(0, 2)).toBe('2 not found');
    expect(endWords(3, 2)).toBe('3 to check · 2 not found');
  });
});
