import { useState } from 'react';
import { coverErrorOr } from '../../lib/coverMove';

interface Props {
  title: string;
  /** Its cover's address; none when it has no cover. */
  src?: string | null;
  srcSet?: string;
  sizes?: string;
  /** Its covers on the other sites that have it, in turn, for when that one doesn't come. */
  others?: string[];
  /** One of many in a list: fetched only as it comes near the screen. */
  lazy?: boolean;
}

const NONE: string[] = [];

/** A series' cover, or its title where it has none or none could be sent. */
export function MangaCover({ title, src, srcSet, sizes, others = NONE, lazy = false }: Props) {
  const [broken, setBroken] = useState<string[]>([]);
  let shown = src;
  if (!shown || broken.includes(shown)) shown = others.find((c) => !broken.includes(c));
  if (!shown) return <span className="mdx-nocover">{title}</span>;
  const failed = shown;
  let loading: 'lazy' | undefined = undefined;
  if (lazy) loading = 'lazy';
  return (
    <img
      key={shown}
      src={shown}
      srcSet={shown === src ? srcSet : undefined}
      sizes={sizes}
      alt=""
      loading={loading}
      decoding="async"
      draggable={false}
      onError={coverErrorOr(() => setBroken((b) => [...b, failed]))}
    />
  );
}
