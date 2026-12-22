/**
 * The id an address has in `shape`'s brackets, as it was before it was encoded. null when the
 * address isn't of that shape, or it's broken or cut off (a % with nothing after it).
 */
export function idIn(address: string, shape: RegExp): string | null {
  const found = address.match(shape);
  if (!found) return null;
  try {
    return decodeURIComponent(found[1]);
  } catch {
    return null;
  }
}
