import { useCallback, useRef } from 'react';
import type { ListEntry, MangaFound, Tracker } from '@breader/shared/manga';
import { remoteOf } from '../../books/remote';
import type { BookEdit, BookRecord, ReadState } from '../../books/types';
import type { ToastMessage } from '../../components/Toast';
import { anilist, mangadex, sources } from '../../lib/mangadex';
import { urlOf } from '../manga/copies';
import type { About } from '../manga/MangaPage';
import { importList, type ImportHands } from './bringIn';
import { importing } from './importState';
import { endWords } from './words';

interface Options {
  records: BookRecord[];
  /** The language series are read in on this device. */
  lang: string;
  /** Into My manga, as a series' page adds it (App.tsx addSeries). */
  add: (about: About, url: string, at?: number) => Promise<BookRecord>;
  editBook: (id: string, patch: BookEdit) => void;
  saveRead: (id: string, read: ReadState) => void;
  say: (text: string, more?: Omit<ToastMessage, 'id' | 'text'>) => void;
  /** Opens Check, from the toast at the end. */
  onCheck: () => void;
}

/** The ids every copy of a series in My manga is read from: its site's series, and each it's filled from. */
function copyIds(rec: BookRecord): string[] {
  const w = remoteOf(rec.url);
  if (!w) return [];
  return [w.key, ...w.also.map((a) => a.key)];
}

/** Brings a list read in Import list into My manga, the shelf filling as it goes (importState.ts). */
export function useListImport(o: Options) {
  const live = useRef(o);
  live.current = o;

  return useCallback(async (tracker: Tracker, entries: ListEntry[]) => {
    if (importing.get().running) return;
    importing.start();
    const hands: ImportHands = {
      lang: live.current.lang,
      malCards: (ids) => anilist.malCards(ids),
      foundKept: (ids, adult) => anilist.foundKept(ids, live.current.lang, adult),
      found: (id, adult) => anilist.found(id, live.current.lang, adult),
      async about(found: MangaFound, adult: boolean): Promise<About> {
        if (found.kind === 'mangadex') return { kind: 'mangadex', series: await mangadex.series(found.card.id, adult) };
        return { kind: 'source', series: await sources.series(found.card.id, adult) };
      },
      had(found) {
        const ids = new Set(found.map((f) => f.card.id));
        const rec = live.current.records.find((r) => r.source === 'remote' && copyIds(r).some((id) => ids.has(id)));
        return rec?.id ?? null;
      },
      add: async (about, url, at) => (await live.current.add(about, url, at ?? undefined)).id,
      setStatus: (id, status) => live.current.editBook(id, { status }),
      setRead: (id, read) => live.current.saveRead(id, read),
      urlOf(found, lang) {
        let readIn = lang;
        if (found.kind === 'mangadex' && found.card.readIn) readIn = found.card.readIn;
        return urlOf(found, null, readIn);
      },
      wait: (ms) => new Promise((done) => window.setTimeout(done, ms)),
      now: () => Date.now(),
    };
    try {
      const result = await importList(tracker, entries, hands, {
        onTotal: importing.total,
        onDone: importing.done,
        onAdded: importing.added,
      });
      importing.end(result.missing);
      // Any checked away elsewhere meanwhile go; those just added may not be in the records yet.
      const ids = new Set(live.current.records.map((r) => r.id));
      for (const id of importing.get().rising) ids.add(id);
      importing.keepOnly(ids);
      const words = endWords(importing.get().unsure.length, result.missing.length);
      if (words) live.current.say(words, { action: { label: 'Check', run: live.current.onCheck }, stay: true });
    } catch (e) {
      importing.stopped();
      live.current.say(e instanceof Error ? e.message : 'The list stopped coming in. Try again.');
    }
  }, []);
}
