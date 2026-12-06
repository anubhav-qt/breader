import { useCallback, useEffect, useRef, useState } from 'react';
import { isOfferedTracker, MOST_TRACKER_NAME, SYNC_TRACKERS, trackerAskKey, type SyncTracker, type TrackerLinkView, type TrackerPrefs, type TrackersAnswer } from '@breader/shared/trackers';
import { IconChain } from '../../components/icons';
import { Modal } from '../../components/Modal';
import { RequestedTag, RequestField } from '../../components/Request';
import { Ring } from '../../components/Ring';
import { flush } from '../../data/sync';
import { askTracker, disconnect, finishLogin, setTrackerPref, startLogin, syncNow, takeBack, trackersNow, useTrackerPrefs, type Finish } from './trackers';
import { failedWords, SITE_NAMES, siteButton, workingLinks, type Busy } from './words';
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

/**
 * Settings, Connect Trackers: each site connected by its own login or disconnected, and the
 * switches that keep the lists where the reader is (server trackers/run.ts). A login the site just
 * sent back is finished here first. Import list is always at the foot, and under it, another
 * tracker asked for by name, which shows as Requested beside the sites.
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
  const [justJoined, setJustJoined] = useState<SyncTracker | null>(null);
  /** Another tracker's name, typed to ask for it, and the ask on its way. */
  const [typed, setTyped] = useState('');
  const [requesting, setRequesting] = useState(false);
  const requestingNow = useRef(false);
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
      if (open.current) setError(failedWords(e));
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
      .catch((e: unknown) => { if (open.current) setError(failedWords(e)); })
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

  const connect = async (tracker: SyncTracker, clientId: string) => {
    if (busyNow.current) return;
    busyNow.current = true;
    setBusy({ tracker, act: 'connect' });
    setError(null);
    try {
      await startLogin(tracker, clientId);
    } catch (e) {
      busyNow.current = false;
      if (!open.current) return;
      setBusy(null);
      setError(failedWords(e));
    }
  };

  const drop = async (tracker: SyncTracker) => {
    if (busyNow.current) return;
    busyNow.current = true;
    setBusy({ tracker, act: 'drop' });
    setError(null);
    try {
      await disconnect(tracker);
      await load();
    } catch (e) {
      if (open.current) setError(failedWords(e));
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
      if (open.current) setError(failedWords(e));
    } finally {
      askingNow.current = false;
      if (open.current) setAsking(false);
    }
  };

  const requested = answer?.requested ?? [];
  const typedKey = trackerAskKey(typed);
  const askedAlready = requested.some((name) => trackerAskKey(name) === typedKey);
  const canRequest = typedKey !== '' && !askedAlready && !isOfferedTracker(typed);

  const request = async () => {
    if (requestingNow.current || !canRequest) return;
    const name = typed.trim().replace(/\s+/g, ' ');
    requestingNow.current = true;
    setRequesting(true);
    setError(null);
    try {
      await askTracker(name);
      if (open.current) {
        setTyped('');
        setAnswer((a) => {
          if (a === null) return a;
          return { ...a, requested: [...a.requested, name] };
        });
      }
    } catch (e) {
      if (open.current) setError(failedWords(e));
    } finally {
      requestingNow.current = false;
      if (open.current) setRequesting(false);
    }
  };

  const sites = SYNC_TRACKERS.filter((t) => answer?.clients[t]);
  const linked = workingLinks(answer);

  return (
    <Modal title="Connect Trackers" onClose={onClose} width={400} className="cs">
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
            void connect(tracker, clientId);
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
      {requested.map((name) => (
        <div key={trackerAskKey(name)} className="cs-site cs-asked">
          <span className="cs-name" translate="no">{name}</span>
          <RequestedTag />
        </div>
      ))}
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
      {answer !== null && (
        <RequestField
          label="Request a Tracker"
          value={typed}
          maxLength={MOST_TRACKER_NAME}
          canAsk={canRequest}
          asking={requesting}
          onChange={(value) => { setTyped(value); setError(null); }}
          onAsk={() => void request()}
        />
      )}
      {error && <p className="il-error cs-error" role="alert">{error}</p>}
    </Modal>
  );
}
