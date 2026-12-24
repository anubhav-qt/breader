import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { IconCamera, IconChat, IconEye, IconKey, IconKeyboard, IconLink, IconList, IconPencil, IconSettings, IconThumb } from '../../components/icons';
import { DEFAULT_LABELS, LABEL_CHARS, readLabels, renameLabel, type LibraryLabels } from '../../data/labels';
import { unsaved, type Unsaved } from '../../data/sync';
import { loginError, sendVerification, type AccountState } from '../../lib/account';
import { springs } from '../../lib/springs';
import { namesOf, useBindings } from '../keys/bindings';
import { setVoting, useRater, useVoting } from '../reader/panelVotes';
import { logOutQuestion } from './logOutQuestion';
import './account.css';

interface Props {
  account: AccountState;
  onLogin: () => void;
  /** Ends the login and clears this browser's library. */
  onLogOut: () => Promise<void>;
  /** The reader's library key, which shares their books. */
  onKey: () => void;
  /** Manga's covers without their titles, or with them; absent where there are no covers to show. */
  coversOnly?: boolean;
  onCoversOnly: () => void;
  /** The guide: everything Breader does. */
  onGuide: () => void;
  /** How much in the guide is new since it was last opened: a dot on the button says so. */
  news: number;
  /** Takes a picture of the page and opens it on Report Bug; on phones, where the header has no camera. */
  onScreenshot: () => void;
  /** Asking for a feature or reporting a bug (features/feedback). */
  onFeedback: () => void;
  /** The keyboard's shortcuts, to change (features/keys); absent where there's no keyboard. */
  onShortcuts?: () => void;
  /** AniList, MyAnimeList and MangaBaka, connected and kept in step (features/lists/ConnectSync.tsx). */
  onTrackers: () => void;
}

/**
 * The header's settings: the guide first, then manga's covers on their own, for the owner the thumbs
 * on panels while reading (reader/panelVotes.ts), the names of the
 * switch between libraries, the library key, AniList and MyAnimeList, a screenshot of a bug, asking for a feature or reporting a bug, and logging
 * in, or who's logged in and logging out.
 */
export function SettingsMenu({ account, onLogin, onLogOut, onKey, coversOnly, onCoversOnly, onGuide, news, onScreenshot, onFeedback, onShortcuts, onTrackers }: Props) {
  const guideKey = namesOf(useBindings(), 'guide')[0];
  const [open, setOpen] = useState(false);
  /** Log out was pressed: what it would lose. */
  const [losing, setLosing] = useState<Unsaved | null>(null);
  const [naming, setNaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  // The owner's accounts only: the thumbs on panels, and on pages whole, in the Panels layout.
  const rater = useRater();
  const voting = useVoting();

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    // Escape closes it and puts the keyboard back on the button, wherever in the menu it was.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      opener.current?.focus();
    };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

  useEffect(() => {
    if (open) return;
    setLosing(null);
    setNaming(false);
    setMessage(null);
  }, [open]);

  const user = account.status === 'in' ? account.user : null;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      setMessage(loginError(e));
    } finally {
      setBusy(false);
    }
  };

  // Out of the menu, into a dialog of its own. Focus steps back to Settings first, so the dialog
  // hands it back there when it closes, not to an item the closed menu took away.
  const leaveFor = (go: () => void) => {
    opener.current?.focus();
    setOpen(false);
    go();
  };

  let ending = (
    <button type="button" className="acct-item" onClick={() => leaveFor(onLogin)}>
      <span>Log in</span>
    </button>
  );
  if (user && losing) {
    ending = (
      <div className="acct-confirm">
        <p>{logOutQuestion(losing)}</p>
        <div className="add-actions">
          <button type="button" className="btn btn-ghost" onClick={() => setLosing(null)} disabled={busy}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run(onLogOut)}>
            {busy ? 'Logging out…' : 'Log out'}
          </button>
        </div>
      </div>
    );
  } else if (user) {
    ending = <button type="button" className="acct-item" onClick={() => void unsaved().then(setLosing)}>Log out</button>;
  }

  return (
    <div className="acct" ref={root}>
      <button
        ref={opener}
        type="button"
        className="btn btn-ghost hdr-icon"
        aria-expanded={open}
        aria-label={news ? 'Settings, with something new in the guide' : 'Settings'}
        title="Settings"
        onClick={() => setOpen((o) => !o)}
      >
        <IconSettings />
        {news > 0 && <span className="acct-dot" aria-hidden="true" />}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            className="acct-menu"
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }}
            transition={springs.snappy}
          >
            {user && (
              <div className="acct-who">
                <span>Logged in as</span>
                <b>{user.email}</b>
              </div>
            )}
            {user && !user.emailVerified && (
              <div className="acct-verify">
                <span>Confirm your email with the link we sent you.</span>
                <button type="button" className="login-link" disabled={busy} onClick={() => void run(async () => { await sendVerification(); setMessage('Sent. Check your inbox.'); })}>
                  Send it again
                </button>
              </div>
            )}
            {message && <p className="acct-message" role="status">{message}</p>}
            {user && <div className="acct-sep" />}
            <button type="button" className="acct-item" onClick={() => leaveFor(onGuide)}>
              <IconList /><span> Guide</span>
              {news > 0 && <span className="acct-new">{`${news} new`}</span>}
              {news === 0 && guideKey && <kbd className="acct-kbd" aria-hidden="true">{guideKey}</kbd>}
            </button>
            {onShortcuts && (
              <button type="button" className="acct-item" onClick={() => leaveFor(onShortcuts)}>
                <IconKeyboard /><span> Keyboard shortcuts</span>
              </button>
            )}
            {/* Stays open, so the covers can be seen changing behind it. */}
            {coversOnly !== undefined && (
              <button type="button" role="switch" aria-checked={coversOnly} className="acct-item acct-toggle" onClick={onCoversOnly}>
                <IconEye /><span> Only covers</span>
                <span className="switch" aria-hidden="true" />
              </button>
            )}
            {rater && (
              <button type="button" role="switch" aria-checked={voting} className="acct-item acct-toggle" onClick={() => setVoting(!voting)}>
                <IconThumb /><span> Panel votes</span>
                <span className="switch" aria-hidden="true" />
              </button>
            )}
            {naming ? (
              <LibraryNames />
            ) : (
              <button type="button" className="acct-item" onClick={() => setNaming(true)}>
                <IconPencil /><span> Rename libraries</span>
              </button>
            )}
            <button type="button" className="acct-item" onClick={() => leaveFor(onKey)}>
              <IconKey /><span> Library key</span>
            </button>
            <button type="button" className="acct-item" onClick={() => leaveFor(onTrackers)}>
              <IconLink /><span> Connect Trackers</span>
            </button>
            <button type="button" className="acct-item acct-camera" onClick={() => leaveFor(onScreenshot)}>
              <IconCamera /><span> Screenshot a Bug</span>
            </button>
            <button type="button" className="acct-item" onClick={() => leaveFor(onFeedback)}>
              <IconChat /><span> Request Feature / Report Bug</span>
            </button>
            {ending}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * The two names of the switch between libraries, side by side as the switch has them.
 * Each is saved as it's left, on Enter, and as the menu closes; a blank one goes back to its default.
 */
function LibraryNames() {
  const [drafts, setDrafts] = useState<LibraryLabels>(readLabels);
  const latest = useRef(drafts);
  latest.current = drafts;

  // Closing the menu takes this away before its fields are left.
  useEffect(() => {
    const last = latest;
    return () => {
      saveName('mine', last.current.mine);
      saveName('shelf', last.current.shelf);
    };
  }, []);

  const field = (which: keyof LibraryLabels, label: string, first: boolean) => (
    <input
      className="acct-name"
      autoFocus={first}
      value={drafts[which]}
      maxLength={LABEL_CHARS}
      placeholder={DEFAULT_LABELS[which]}
      aria-label={label}
      onChange={(e) => setDrafts({ ...drafts, [which]: e.target.value })}
      onBlur={() => saveName(which, drafts[which])}
      onKeyDown={(e) => { if (e.key === 'Enter') saveName(which, drafts[which]); }}
    />
  );

  return (
    <div className="acct-names">
      <span>Library names</span>
      <div className="acct-names-row">
        {field('mine', 'Name for your own library', true)}
        {field('shelf', 'Name for the shared libraries', false)}
      </div>
    </div>
  );
}

/** Saves one of the names, where it changed. */
function saveName(which: keyof LibraryLabels, name: string) {
  if (name.trim() === readLabels()[which]) return;
  renameLabel(which, name);
}
