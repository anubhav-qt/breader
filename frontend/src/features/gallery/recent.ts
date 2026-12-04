/** How many heroes Recent shows across: one on phones, two at middling widths, three when wide. */
export function heroesFor(width: number): number {
  if (width >= 1180) return 3;
  if (width >= 720) return 2;
  return 1;
}
