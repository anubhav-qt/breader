/** The last item that passes, as `findLast` finds it in newer browsers. */
export function lastWhere<T>(items: T[], test: (item: T) => boolean): T | undefined {
  return items[lastIndexWhere(items, test)];
}

export function lastIndexWhere<T>(items: T[], test: (item: T) => boolean): number {
  let i = items.length - 1;
  while (i >= 0 && !test(items[i])) i--;
  return i;
}
