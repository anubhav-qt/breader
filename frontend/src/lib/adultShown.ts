import { useCallback, useState } from 'react';

/*
 * Whether 18+ books and manga show in Personal, Shared and Public: one switch for all of them, on
 * this device, always in the header.
 * On until the reader turns it off (out in public, say), and then hidden on all three until they
 * turn it on again. Browse keeps its own.
 */

/** Where the switch is kept, on this device. */
export const ADULT_SHOWN = 'breader.adultShown.v1';

/** The switch as kept: on with nothing kept, or with something odd kept; off only when kept off. */
export function readAdultShown(raw: string | null): boolean {
  return raw !== 'false';
}

function load(): boolean {
  try {
    return readAdultShown(localStorage.getItem(ADULT_SHOWN));
  } catch {
    return true;
  }
}

function keep(shown: boolean): void {
  try {
    localStorage.setItem(ADULT_SHOWN, String(shown));
  } catch {
    // Not kept (a private window): it still holds until the page closes.
  }
}

/** The switch, and its flip. */
export function useAdultShown(): [boolean, () => void] {
  const [shown, setShown] = useState<boolean>(load);
  const flip = useCallback(() => {
    setShown((was) => {
      const next = !was;
      keep(next);
      return next;
    });
  }, []);
  return [shown, flip];
}

/** The books to show: all while the switch is on, none that are 18+ while it's off. */
export function withoutAdult<T extends { adult?: boolean }>(items: T[], shown: boolean): T[] {
  if (shown) return items;
  return items.filter((item) => item.adult !== true);
}

/** Every one of these books is hidden by the switch: there are some, and all are 18+, and it's off. */
export function allHidden<T extends { adult?: boolean }>(items: T[], shown: boolean): boolean {
  if (shown) return false;
  if (items.length === 0) return false;
  return withoutAdult(items, false).length === 0;
}
