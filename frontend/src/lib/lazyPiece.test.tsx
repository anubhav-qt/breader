import { Suspense, type ComponentType } from 'react';
import { renderToReadableStream } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { lazyPiece, renewPieces } from './lazyPiece';

async function shown(Piece: ReturnType<typeof lazyPiece<ComponentType>>): Promise<string> {
  const page = await renderToReadableStream(<Suspense><Piece /></Suspense>, { onError: () => {} });
  await page.allReady;
  return new Response(page).text();
}

const Dialog = () => <p>here</p>;

describe('a piece of the app that comes when it’s first shown', () => {
  it('is fetched once, however often it’s shown', async () => {
    const load = vi.fn(async () => ({ default: Dialog }));
    const Piece = lazyPiece(load);
    expect(load).not.toHaveBeenCalled();
    expect(await shown(Piece)).toContain('here');
    renewPieces();
    expect(await shown(Piece)).toContain('here');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('is asked for again after it didn’t come, once what showed it has closed', async () => {
    const load = vi.fn(async () => ({ default: Dialog }));
    load.mockRejectedValueOnce(new TypeError('Importing a module script failed.'));
    const Piece = lazyPiece(load);
    expect(await shown(Piece)).not.toContain('here');
    // Until then it isn't, or one being shown would ask without end.
    expect(await shown(Piece)).not.toContain('here');
    expect(load).toHaveBeenCalledTimes(1);
    renewPieces();
    expect(await shown(Piece)).toContain('here');
    expect(load).toHaveBeenCalledTimes(2);
  });
});
