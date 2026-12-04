import { useCallback, useEffect, useRef, useState } from 'react';
import type { TrackerLinkView, TrackerPrefs, TrackersAnswer } from '@breader/shared/trackers';
import { TRACKERS, type Tracker } from '@breader/shared/manga';
import { IconChain } from '../../components/icons';
import { Modal } from '../../components/Modal';
import { Ring } from '../../components/Ring';
import { flush } from '../../data/sync';
import { disconnect, finishLogin, setTrackerPref, startLogin, syncNow, takeBack, trackersNow, useTrackerPrefs, type Finish } from './trackers';
import { SITE_NAMES, siteButton, workingLinks, type Busy } from './words';
import './lists.css';

interface Props {
  /** Gives a reader without a library one, quietly: the sites are kept for a library. */
  ready: () => Promise<void>;
  onClose: () => void;
  /** Import list, by user name (ImportList.tsx). */
  onImport: () => void;
}

/** The switches, in the order the sheet shows them; all but Sync do nothing while it's off. */
const SWITCHES: { key: keyof TrackerPrefs; name: string }[] = [
  { key: 'sync', name: 'Sync' },
  { key: 'auto', name: 'Auto Sync' },
  { key: 'all', name: 'Sync all' },
  { key: 'adult', name: 'Sync 18+' },
];

/** How often a queued Sync now asks whether the sync has caught up. */
const QUEUED_POLL_MS = 5_000;

const failed = (e: unknown) => {
  if (e instanceof Error) return e.message;
  return 'That didn’t work. Try again.';
};

/**
 * Settings, AniList and MAL: each site connected by its own login or disconnected, and the
 * switches that keep the lists where the reader is (server trackers/run.ts). A login the site just
 * sent back is finished here first. Import list is always at the foot.
 */
export function ConnectSync({ ready, onClose, onImport }: Props) {
  const prefs = useTrackerPrefs();
  const [answer, setAnswer] = useState<TrackersAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The site being connected or disconnected, and which of the two. */
  const [busy, setBusy] = useState<Busy | null>(null);
  /** Sync now being asked for, before the server says it's queued. */
  const [asking, setAsking] = useState(false);
  /** The same two as they are this moment: a click straight after another comes before React draws. */
  const busyNow = useRef(false);
  const askingNow = useRef(false);
  /** The site a login just connected: its chain joins as the sheet opens. */
  const [justJoined, setJustJoined] = useState<Tracker | null>(null);
  /** Closed: answers still coming change nothing. */
  const open = useRef(true);

  /** Held apart, so a new one each render doesn't load again. */
  const readyNow = useRef(ready);
  readyNow.current = ready;

  /**
   * The login the site sent back, taken once for this sheet, and its finishing: React runs the
   * effect below twice while developing, and the login must be sent once.
   */
  const back = useRef<Finish | 'refused' | null | undefined>(undefined);
  const finishing = useRef<Promise<TrackerLinkView> | null>(null);

  const load = useCallback(async () => {
    try {
      await readyNow.current();
      const now = await trackersNow();
      if (open.current) setAnswer(now);
    } catch (e) {
      if (open.current) setError(failed(e));
    }
  }, []);

  useEffect(() => {
    open.current = true;
    if (back.current === undefined) back.current = takeBack();
    const login = back.current;
    if (login === null || login === 'refused') {
      void load();
      return () => { open.current = false; };
    }
    busyNow.current = true;
    setBusy({ tracker: login.tracker, act: 'connect' });
    // The library is on the server first: a login is kept for a library.
    finishing.current ??= readyNow.current().then(() => finishLogin(login));
    finishing.current
      .then(() => { if (open.current) setJustJoined(login.tracker); })
      .catch((e: unknown) => { if (open.current) setError(failed(e)); })
      .finally(() => {
        busyNow.current = false;
        if (!open.current) return;
        setBusy(null);
        void load();
      });
    return () => { open.current = false; };
  }, [load]);

  // Back from the site's page without logging in, a browser may show this page as it was left:
  // still connecting, every button off.
  useEffect(() => {
    const shown = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      busyNow.current = false;
      setBusy(null);
    };
    window.addEventListener('pageshow', shown);
    return () => window.removeEventListener('pageshow', shown);
  }, []);

  // Queued: asked again now and then, till the sync has caught every series up.
  const queued = answer?.asked === true;
  useEffect(() => {
    if (!queued) return;
    const poll = window.setInterval(() => {
      trackersNow().then(
        (now) => { if (open.current) setAnswer(now); },
        () => {},
      );
    }, QUEUED_POLL_MS);
    return () => window.clearInterval(poll);
  }, [queued]);

  const connect = (tracker: Tracker, clientId: string) => {
    if (busyNow.current) return;
    busyNow.current = true;
    setBusy({ tracker, act: 'connect' });
    startLogin(tracker, clientId);
  };

  const drop = async (tracker: Tracker) => {
    if (busyNow.current) return;
    busyNow.current = true;
    setBusy({ tracker, act: 'drop' });
    setError(null);
    try {
      await disconnect(tracker);
      await load();
    } catch (e) {
      if (open.current) setError(failed(e));
    } finally {
      busyNow.current = false;
      if (open.current) setBusy(null);
    }
  };

  /** Asks the server for a sync, the switches it's to go by sent first. */
  const queueSync = async () => {
    await flush();
    await syncNow();
  };

  const flip = (key: keyof TrackerPrefs) => {
    const on = !prefs[key];
    setTrackerPref(key, on);
    // A switch changed: Sync now may be asked again with it.
    setAnswer((a) => {
      if (a === null) return a;
      return { ...a, asked: false };
    });
    // Series sent before Sync all, but left off the list then, are looked at again.
    if (key === 'all' && on) void queueSync().catch(() => {});
  };

  const askSync = async () => {
    if (askingNow.current || queued) return;
    askingNow.current = true;
    setAsking(true);
    setError(null);
    try {
      await queueSync();
      if (open.current) {
        setAnswer((a) => {
          if (a === null) return a;
          return { ...a, asked: true };
        });
      }
    } catch (e) {
      if (open.current) setError(failed(e));
    } finally {
      askingNow.current = false;
      if (open.current) setAsking(false);
    }
  };

  const sites = TRACKERS.filter((t) => answer?.clients[t]);
  const linked = workingLinks(answer);

  return (
    <Modal title="AniList and MAL" onClose={onClose} width={400} className="cs">
      {answer === null && error === null && (
        <p className="cs-wait" aria-busy="true">
          <Ring size={16} />
        </p>
      )}
      {sites.map((tracker) => {
        const link = answer?.links.find((l) => l.tracker === tracker);
        const clientId = answer?.clients[tracker] ?? '';
        const { label, joined } = siteButton(tracker, link, busy);
        let className = 'btn btn-quiet cs-btn';
        if (joined) className = 'btn btn-primary cs-btn is-joined';
        if (joined && justJoined === tracker) className += ' is-new';
        const working = busy?.tracker === tracker;
        const press = () => {
          if (link !== undefined) {
            void drop(tracker);
          } else {
            connect(tracker, clientId);
          }
        };
        return (
          <div key={tracker} className="cs-site">
            <span className="cs-site-who">
              <span className="cs-name">{SITE_NAMES[tracker]}</span>
              {link && <span className="cs-user" translate="no">{link.user}</span>}
            </span>
            <button type="button" className={className} aria-label={label} title={label} aria-busy={working} disabled={busy !== null} onClick={press}>
              <IconChain />
            </button>
          </div>
        );
      })}
      {linked.length > 0 && (
        <div className="cs-switches">
          {SWITCHES.map(({ key, name }) => {
            const inert = key !== 'sync' && !prefs.sync;
            return (
              <button key={key} type="button" role="switch" aria-checked={prefs[key]} className="cs-switch" disabled={inert} onClick={() => flip(key)}>
                <span>{name}</span>
                <span className="switch" aria-hidden="true" />
              </button>
            );
          })}
        </div>
      )}
      <div className="cs-actions">
        {linked.length > 0 && prefs.sync && !prefs.auto && (
          <button type="button" className="btn btn-primary cs-sync" disabled={asking || queued} onClick={() => void askSync()}>
            {queued && <Ring size={14} />}
            <span>{queued ? 'Queued' : 'Sync now'}</span>
          </button>
        )}
        <button type="button" className="btn btn-quiet" onClick={onImport}>Import list</button>
      </div>
      {error && <p className="il-error cs-error" role="alert">{error}</p>}
    </Modal>
  );
}
