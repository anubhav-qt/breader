import { Component, Suspense } from 'react';
import type { Elements } from '../lib/elements';
import { renewPieces } from '../lib/lazyPiece';
import { report } from '../lib/report';
import { isReloading, reloadsForPiece } from '../lib/stale-build';

interface Props {
  children: Elements;
  /** What shows in its place once something inside broke: nothing, unless given. */
  instead?: Elements;
  /** Something inside broke: closes it, so the next one starts afresh. */
  onFail?: () => void;
}

/**
 * Keeps what breaks inside it from taking the rest of the page along: React clears the whole page
 * for an error no boundary caught.
 */
export class Boundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(err: unknown) {
    // A piece of the app the last release took away: the page reloads onto the build that has it.
    if (isReloading() || reloadsForPiece(err)) return;
    report(err);
    renewPieces();
    this.props.onFail?.();
  }

  render() {
    if (this.state.failed) return this.props.instead ?? null;
    return this.props.children;
  }
}

/** Round a dialog or page that comes in a piece of its own (lib/lazyPiece.tsx): `onFail` closes it if it breaks or never comes. */
export function Piece({ children, onFail }: { children: Elements; onFail?: () => void }) {
  return (
    <Boundary onFail={onFail}>
      <Suspense fallback={null}>{children}</Suspense>
    </Boundary>
  );
}
