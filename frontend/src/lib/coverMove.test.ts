import { beforeEach, describe, expect, it, vi } from 'vitest';

const HOME = 'https://home.example';
const AZ = 'https://az.example';

/** What the next server is for each failed address, as lib/api.ts would say. */
let moves: Map<string, { from: string; to: string }>;

vi.mock('./api', () => ({
  nextMangaServer: async (url: string) => moves.get(url) ?? null,
}));

const { coverErrorOr, moveCover, movedList } = await import('./coverMove.ts');

/** An <img> as far as moving it goes, with currentSrc set by hand as the browser would. */
interface Picture {
  src: string;
  srcset: string;
  currentSrc: string;
  dataset: DOMStringMap;
}

function picture(src: string, srcset = ''): Picture {
  return { src, srcset, currentSrc: src, dataset: {} };
}

const asImg = (p: Picture) => p as unknown as HTMLImageElement;

const small = `${HOME}/v1/manga/anilist/cover/1?size=256`;
const big = `${HOME}/v1/manga/anilist/cover/1?size=512`;

beforeEach(() => {
  moves = new Map();
});

describe('moving a cover', () => {
  it('moves every address in a list, and only those on that server', () => {
    const list = `${small} 256w, ${big} 512w, ${HOME}.org/x 1w`;
    expect(movedList(list, HOME, AZ)).toBe(`${AZ}/v1/manga/anilist/cover/1?size=256 256w, ${AZ}/v1/manga/anilist/cover/1?size=512 512w, ${HOME}.org/x 1w`);
  });

  it('loads a cover from the next server when its own is away', async () => {
    moves.set(small, { from: HOME, to: AZ });
    const img = picture(small, `${small} 256w, ${big} 512w`);
    expect(await moveCover(asImg(img))).toBe(true);
    expect(img.src).toBe(small.replace(HOME, AZ));
    expect(img.srcset).toBe(`${small.replace(HOME, AZ)} 256w, ${big.replace(HOME, AZ)} 512w`);
    expect(img.dataset.triedOn).toBe(HOME);
  });

  it('never goes back to a server it already failed on', async () => {
    const there = small.replace(HOME, AZ);
    moves.set(small, { from: HOME, to: AZ });
    moves.set(there, { from: AZ, to: HOME });
    const img = picture(small);
    expect(await moveCover(asImg(img))).toBe(true);
    img.currentSrc = img.src;
    expect(await moveCover(asImg(img))).toBe(false);
    expect(img.src).toBe(there);
  });

  it('leaves a cover its server answered for', async () => {
    const img = picture(small);
    expect(await moveCover(asImg(img))).toBe(false);
    expect(img.src).toBe(small);
    expect(img.dataset.triedOn).toBeUndefined();
  });

  it('shows what stands in for it only once it can’t move on', async () => {
    moves.set(small, { from: HOME, to: AZ });
    const broken = vi.fn();
    const onError = coverErrorOr(broken);
    const img = picture(small);
    onError({ currentTarget: asImg(img) });
    await vi.waitFor(() => expect(img.src).toBe(small.replace(HOME, AZ)));
    expect(broken).not.toHaveBeenCalled();
    img.currentSrc = img.src;
    onError({ currentTarget: asImg(img) });
    await vi.waitFor(() => expect(broken).toHaveBeenCalledTimes(1));
  });
});
