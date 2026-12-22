import type { MangaFound } from '@breader/shared/manga';
import { remoteOf } from '../../books/remote';
import { mangadex, sources } from '../../lib/mangadex';
import { urlOf } from '../manga/copies';
import { firstLang, langOf } from '../manga/pageLang';
import type { About } from '../manga/MangaPage';

/*
 * A series found on a site, made ready to go into My manga as a series' page adds one: what its
 * site says of it, and the url it's read from. For an import (useListImport.ts) and Check's Not it.
 */

/** What the series' site says of it. */
export async function aboutOf(found: MangaFound, adult: boolean): Promise<About> {
  if (found.kind === 'mangadex') return { kind: 'mangadex', series: await mangadex.series(found.card.id, adult) };
  return { kind: 'source', series: await sources.series(found.card.id, adult) };
}

/** The url a copy is read from: in the language a search found it whole in, else the first of those picked (MangaPrefs.lang). */
export function readUrlOf(found: MangaFound, picked: string): string {
  const readIn = langOf(found) ?? firstLang(picked);
  return urlOf(found, null, readIn);
}

/** The ids every copy of a series is read from, by its url: its site's series, and each it's filled from. */
export function copiesOf(url: string | undefined): string[] {
  const remote = remoteOf(url);
  if (!remote) return [];
  return [remote.key, ...remote.also.map((a) => a.key)];
}
