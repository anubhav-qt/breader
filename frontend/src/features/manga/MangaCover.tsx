import { useState } from 'react';
import { coverErrorOr } from '../../lib/coverMove';

interface Props {
  title: string;
  /** Its cover's address; none when it has no cover. */
  src?: string | null;
  srcSet?: string;
  sizes?: string;
  /** One of many in a list: fetched only as it comes near the screen. */
  lazy?: boolean;
}

/** A series' cover, or its title where it has none or no server could send it. */
export function MangaCover({ title, src, srcSet, sizes, lazy = false }: Props) {
  const [broken, setBroken] = useState<string | null>(null);
  if (!src || broken === src) return <span className="mdx-nocover">{title}</span>;
  let loading: 'lazy' | undefined = undefined;
  if (lazy) loading = 'lazy';
  return <img src={src} srcSet={srcSet} sizes={sizes} alt="" loading={loading} decoding="async" draggable={false} onError={coverErrorOr(() => setBroken(src))} />;
}
