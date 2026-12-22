import { lazy, type ComponentProps, type ComponentType } from 'react';

/** Makes afresh each piece that didn't come. */
const missing = new Set<() => void>();

/**
 * A piece of the app fetched when it's first shown. React's own lazy remembers a piece that didn't
 * come and never asks again; this one is asked for again after renewPieces.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any component at all, as React's own lazy takes
export function lazyPiece<C extends ComponentType<any>>(load: () => Promise<{ default: C }>): ComponentType<ComponentProps<C>> {
  const ask = () => lazy(() => load().catch((err: unknown) => {
    missing.add(renew);
    throw err;
  }));
  let Now = ask();
  const renew = () => { Now = ask(); };
  return function LazyPiece(props: ComponentProps<C>) {
    return <Now {...props} />;
  };
}

/** Pieces that didn't come are asked for again the next time they're shown (Boundary.tsx, as it closes one). */
export function renewPieces() {
  for (const renew of missing) renew();
  missing.clear();
}
