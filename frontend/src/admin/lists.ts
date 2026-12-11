import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FeedbackItem } from '@breader/shared/feedback';
import type { ExtensionAdminRow } from '@breader/shared/extensions';
import type { Admin } from './types';

/** How often the lists are asked for again while the page is open. */
const EVERY_MS = 60_000;

/**
 * The feedback and readers' sources lists, for the top bar's marks (marks.ts): asked for at once
 * and every minute, kept from the cards' own asking, and asked for again after a change made here.
 * The `admin` given back does all that; the parts use it in place of the one given in.
 */
export function useLists(admin: Admin) {
  const [feedback, setFeedback] = useState<FeedbackItem[] | null>(null);
  const [sources, setSources] = useState<ExtensionAdminRow[] | null>(null);

  const loadFeedback = useCallback(async () => {
    try {
      setFeedback(await admin.feedback());
    } catch {
      // The mark keeps what it had; the Feedback part says what went wrong.
    }
  }, [admin]);

  const loadSources = useCallback(async () => {
    try {
      setSources(await admin.sources(false));
    } catch {
      // The mark keeps what it had; the Sources part says what went wrong.
    }
  }, [admin]);

  useEffect(() => {
    setFeedback(null);
    setSources(null);
    void loadFeedback();
    void loadSources();
    const t = window.setInterval(() => {
      void loadFeedback();
      void loadSources();
    }, EVERY_MS);
    return () => window.clearInterval(t);
  }, [loadFeedback, loadSources]);

  const watched = useMemo<Admin>(() => ({
    ...admin,
    async feedback() {
      const items = await admin.feedback();
      setFeedback(items);
      return items;
    },
    async feedbackDone(id, done, reply) {
      await admin.feedbackDone(id, done, reply);
      void loadFeedback();
    },
    async feedbackWorking(id, working) {
      await admin.feedbackWorking(id, working);
      void loadFeedback();
    },
    async sources(all) {
      const rows = await admin.sources(all);
      if (!all) setSources(rows);
      return rows;
    },
    async sourcesAct(pkgs, act) {
      const changed = await admin.sourcesAct(pkgs, act);
      void loadSources();
      return changed;
    },
  }), [admin, loadFeedback, loadSources]);

  return { feedback, sources, admin: watched };
}
