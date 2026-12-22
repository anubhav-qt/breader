import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Boundary } from './Boundary';

/*
 * What happens as something inside a boundary throws. React's own part, showing it, was seen in a
 * real browser: there is no page here.
 */

const does = vi.hoisted(() => ({
  report: vi.fn(),
  renewPieces: vi.fn(),
  reloading: false,
  reloads: false,
}));
vi.mock('../lib/report', () => ({ report: does.report }));
vi.mock('../lib/lazyPiece', () => ({ renewPieces: does.renewPieces }));
vi.mock('../lib/stale-build', () => ({ isReloading: () => does.reloading, reloadsForPiece: () => does.reloads }));

const boundary = (onFail?: () => void) => new Boundary({ children: 'inside' as '', instead: 'instead' as '', onFail });

describe('a boundary', () => {
  const err = new Error('broken');
  beforeEach(() => {
    does.report.mockClear();
    does.renewPieces.mockClear();
    does.reloading = false;
    does.reloads = false;
  });

  it('shows what’s inside, and what it was given instead once that threw', () => {
    const b = boundary();
    expect(b.render()).toBe('inside');
    b.state = Boundary.getDerivedStateFromError();
    expect(b.render()).toBe('instead');
  });

  it('sends the error once, then closes what broke, its code asked for afresh the next time', () => {
    const onFail = vi.fn();
    boundary(onFail).componentDidCatch(err);
    expect(does.report).toHaveBeenCalledExactlyOnceWith(err);
    expect(does.renewPieces).toHaveBeenCalledOnce();
    expect(onFail).toHaveBeenCalledOnce();
  });

  it('says and sends nothing where the page reloads onto a new build', () => {
    const onFail = vi.fn();
    does.reloads = true;
    boundary(onFail).componentDidCatch(err);
    does.reloads = false;
    does.reloading = true;
    boundary(onFail).componentDidCatch(err);
    expect(does.report).not.toHaveBeenCalled();
    expect(onFail).not.toHaveBeenCalled();
  });
});
