import { describe, expect, it } from 'vitest';
import { logOutQuestion } from './logOutQuestion';

describe('what Log out asks', () => {
  it.each([
    [[], 0, 'Log out of this browser?'],
    [[], 1, '1 change hasn’t synced and would be lost. Log out anyway?'],
    [[], 4, '4 changes haven’t synced and would be lost. Log out anyway?'],
    [['Dune'], 0, '“Dune” is only in this browser and would be deleted. Log out anyway?'],
    [['Dune', 'Emma'], 0, '“Dune” and “Emma” are only in this browser and would be deleted. Log out anyway?'],
    [['A', 'B', 'C'], 0, '“A”, “B” and “C” are only in this browser and would be deleted. Log out anyway?'],
    [['A', 'B', 'C', 'D', 'E'], 2, '“A”, “B”, “C” and 2 more are only in this browser and would be deleted. 2 changes haven’t synced and would be lost. Log out anyway?'],
  ])('with %j only here and %i changes not sent', (books, changes, question) => {
    expect(logOutQuestion({ books, changes })).toBe(question);
  });
});
