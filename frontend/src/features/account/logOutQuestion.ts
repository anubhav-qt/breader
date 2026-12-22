import type { Unsaved } from '../../data/sync';

/** Books named before the rest are only counted. */
const NAMED = 3;

function named(books: string[]): string {
  const names = books.slice(0, NAMED).map((title) => `“${title}”`);
  const more = books.length - names.length;
  if (more > 0) names.push(`${more} more`);
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** What Log out asks, naming the books it would delete for good. */
export function logOutQuestion({ books, changes }: Unsaved): string {
  if (!books.length && !changes) return 'Log out of this browser?';
  const lost: string[] = [];
  if (books.length === 1) lost.push(`${named(books)} is only in this browser and would be deleted.`);
  if (books.length > 1) lost.push(`${named(books)} are only in this browser and would be deleted.`);
  if (changes === 1) lost.push('1 change hasn’t synced and would be lost.');
  if (changes > 1) lost.push(`${changes} changes haven’t synced and would be lost.`);
  return `${lost.join(' ')} Log out anyway?`;
}
