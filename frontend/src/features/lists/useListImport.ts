import { useCallback, useRef } from 'react';
import type { SyncTracker } from '@breader/shared/trackers';
import type { BookEdit, BookRecord, ReadState } from '../../books/types';
import type { ToastMessage } from '../../components/Toast';
import { anilist } from '../../lib/mangadex';
import type { About } from '../manga/MangaPage';
import { importList, type ImportHands, type ListIds, type ListLots } from './bringIn';
import { importing } from './importState';
import { aboutOf, copiesOf, readUrlOf } from './series';
import { endRoom, endWords } from './words';

interface Options {
  records: BookRecord[];
  /** The languages picked on this device, the one liked best first (MangaPrefs.lang). */
  lang: string;
  /** A library on the server first: the ids found go with each series, and need one to go to. */
  ready: () => Promise<void>;
  /** Into My manga, as a series' page adds it (App.tsx addSeries), with its ids on the lists. */
  add: (about: About, url: string, at: number | undefined, found: ListIds) => Promise<BookRecord>;
  /** Back into My manga from only a shared library. */
  setSharedOnly: (id: string, sharedOnly: boolean) => void;
  editBook: (id: string, patch: BookEdit) => void;
  saveRead: (id: string, read: ReadState) => void;
  say: (text: string, more?: Omit<ToastMessage, 'id' | 'text'>) => void;
  /** Opens Check, from the toast at the end. */
  onCheck: () => void;
}

/** Brings a list read in Import list into My manga, lot by lot as it comes, the shelf filling as it goes (importState.ts). */
export function useListImport(o: Options) {
  const live = useRef(o);
  live.current = o;

  return useCallback(async (tracker: SyncTracker, lots: ListLots) => {
    try {
      await live.current.ready();
    } catch (e) {
      live.current.say(e instanceof Error ? e.message : 'The list stopped coming in. Try again.');
      return;
    }
    if (!importing.start()) {
      live.current.say('A list is still coming in.');
      return;
    }
    const hands: ImportHands = {
      lang: live.current.lang,
      malCards: (ids) => anilist.malCards(ids),
      foundKept: (ids, adult) => anilist.foundKept(ids, live.current.lang, adult),
      found: (id, adult) => anilist.found(id, live.current.lang, adult),
      about: aboutOf,
      had(found) {
        const ids = new Set(found.map((f) => f.card.id));
        const rec = live.current.records.find((r) => r.source === 'remote' && copiesOf(r.url).some((id) => ids.has(id)));
        return rec?.id ?? null;
      },
      add: async (about, url, at, on) => (await live.current.add(about, url, at ?? undefined, on)).id,
      bringBack: (id) => live.current.setSharedOnly(id, false),
      setStatus: (id, status) => live.current.editBook(id, { status }),
      setRead: (id, read) => live.current.saveRead(id, read),
      urlOf: readUrlOf,
      wait: (ms) => new Promise((done) => window.setTimeout(done, ms)),
      now: () => Date.now(),
    };
    try {
      const result = await importList(tracker, lots, hands, {
        onTotal: importing.total,
        onDone: importing.done,
        onAdded: importing.added,
      });
      importing.end(result.missing);
      // Any checked away elsewhere meanwhile go; those just added may not be in the records yet.
      const ids = new Set(live.current.records.map((r) => r.id));
      for (const id of importing.get().rising) ids.add(id);
      importing.keepOnly(ids);
      const unsure = importing.get().unsure.length;
      const words = endWords(unsure, result.missing.length);
      const room = endRoom(unsure, result.missing.length);
      if (words) live.current.say(words, { action: { label: 'Check', run: live.current.onCheck }, stay: true, room, check: true });
    } catch (e) {
      importing.stopped();
      live.current.say(e instanceof Error ? e.message : 'The list stopped coming in. Try again.');
    }
  }, []);
}
