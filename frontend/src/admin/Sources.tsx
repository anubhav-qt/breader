import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { TRIAL_STEPS, type ExtensionAdminRow, type ExtensionState, type TrialStepResult } from '@breader/shared/extensions';
import { IconCheck, IconDash } from '../components/icons';
import { Ring } from '../components/Ring';
import { springs } from '../lib/springs';
import { ago } from './format';
import { Label, Seg } from './parts';
import { countOf, factsOf, shownRows, tickedOf, type Show, type TickState } from './sourcesView';
import type { Admin, SourceAct } from './types';

/*
 * Readers' own sources (docs/extensions-plan.md): what readers asked for and how its trial went,
 * waiting for the owner's pick; what's approved, off or refused; or the whole store. Tick some,
 * then try, approve or refuse them at once.
 */

const SHOWS: Array<{ v: Show; label: string }> = [
  { v: 'pick', label: 'To pick' },
  { v: 'approved', label: 'Approved' },
  { v: 'off', label: 'Off' },
  { v: 'refused', label: 'Refused' },
  { v: 'store', label: 'All of the store' },
];

const STATE_WORDS: Record<ExtensionState, string> = {
  new: 'Not tried',
  queued: 'Trying',
  passed: 'Passed',
  failed: 'Failed',
  approved: 'Approved',
  refused: 'Refused',
  off: 'Off',
};

const STEP_WORDS: Record<string, string> = {
  install: 'Install',
  list: 'List',
  search: 'Search',
  chapters: 'Chapters',
  pages: 'Pages',
  pictures: 'Pictures',
};

const ACTS: Array<{ act: SourceAct; label: string; className: string }> = [
  { act: 'trial', label: 'Try', className: 'btn btn-quiet adm-small' },
  { act: 'approve', label: 'Approve', className: 'btn btn-primary adm-small' },
  { act: 'refuse', label: 'Refuse', className: 'btn btn-danger adm-small' },
];

export function SourcesCard({ admin }: { admin: Admin }) {
  const [show, setShow] = useState<Show>('pick');
  const [worth, setWorth] = useState<ExtensionAdminRow[] | null>(null);
  const [store, setStore] = useState<ExtensionAdminRow[] | null>(null);
  const [find, setFind] = useState('');
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Held at once, so a second click before the page redraws sends nothing.
  const acting = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (all: boolean) => {
    try {
      const rows = await admin.sources(all);
      if (all) setStore(rows);
      else setWorth(rows);
      setError(null);
    } catch (e) {
      setError(messageOf(e));
    }
  }, [admin]);

  useEffect(() => {
    void load(false);
  }, [load]);
  useEffect(() => {
    if (show === 'store' && !store) void load(true);
  }, [show, store, load]);
  // A trial runs on its own: while one waits, the list is asked again every few seconds.
  const trying = (worth ?? []).some((r) => r.state === 'queued');
  useEffect(() => {
    if (!trying) return;
    const t = window.setInterval(() => void load(false), 5000);
    return () => window.clearInterval(t);
  }, [trying, load]);

  const rows = useMemo(() => shownRows(show, worth, store, find), [show, worth, store, find]);
  const pick = (v: Show) => {
    setShow(v);
    setTicked(new Set());
    setOpen(null);
  };
  const tick = (pkg: string) => {
    const next = new Set(ticked);
    if (next.has(pkg)) next.delete(pkg);
    else next.add(pkg);
    setTicked(next);
  };
  const tickAll = () => {
    if (rows && rows.length > 0 && rows.every((r) => ticked.has(r.pkg))) {
      setTicked(new Set());
      return;
    }
    setTicked(new Set((rows ?? []).map((r) => r.pkg)));
  };
  const act = async (what: SourceAct) => {
    if (acting.current || ticked.size === 0) return;
    acting.current = true;
    setBusy(true);
    try {
      await admin.sourcesAct([...ticked], what);
      setTicked(new Set());
      await load(false);
      if (store) await load(true);
    } catch (e) {
      setError(messageOf(e));
    }
    acting.current = false;
    setBusy(false);
  };

  return (
    <section className="adm-card adm-src" aria-label="Sources">
      <div className="adm-src-h">
        <Seg value={show} onChange={pick} label="Show" options={SHOWS.map((s) => ({ v: s.v, label: <SegLabel text={s.label} count={countOf(s.v, worth, store)} /> }))} />
        <input
          className="adm-src-find"
          type="search"
          value={find}
          maxLength={100}
          placeholder="Find a source"
          aria-label="Find a source"
          onChange={(e) => setFind(e.target.value)}
        />
      </div>
      {error && <p className="adm-bad" role="alert">{error}</p>}
      <AnimatePresence initial={false}>
        {ticked.size > 0 && (
          <motion.div key="bulk" className="adm-fold" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={springs.snappy}>
            <div className="adm-src-bulk">
              <span>{`${ticked.size} ticked`}</span>
              {ACTS.map((a) => (
                <button key={a.act} type="button" className={a.className} disabled={busy} onClick={() => void act(a.act)}>{a.label}</button>
              ))}
              <button type="button" className="btn btn-ghost adm-small" disabled={busy} onClick={() => setTicked(new Set())}>Clear</button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {!rows && !error && <p className="adm-src-wait" aria-label="Loading"><Ring size={20} /></p>}
      {rows && rows.length > 0 && (
        <div className="adm-src-list" role="list">
          <div className="adm-src-row is-head">
            <Tick state={tickedOf(rows, ticked)} label="Tick every one shown" onClick={tickAll} />
          </div>
          {rows.map((r) => (
            <SourceRow key={r.pkg} r={r} ticked={ticked.has(r.pkg)} open={open === r.pkg} onTick={() => tick(r.pkg)} onOpen={() => setOpen(open === r.pkg ? null : r.pkg)} />
          ))}
        </div>
      )}
    </section>
  );
}

function SegLabel({ text, count }: { text: string; count: number | null }) {
  return (
    <span className="adm-src-seg">
      <span>{text}</span>
      {count !== null && <span className="adm-count">{String(count)}</span>}
    </span>
  );
}

/** Add to's tick box (features/add/addTo.css), on its own. */
function Tick({ state, label, onClick }: { state: TickState; label: string; onClick: () => void }) {
  return (
    <button type="button" role="checkbox" aria-checked={state} aria-label={label} className="adm-tick" onClick={onClick}>
      {state === 'true' && <IconCheck />}
      {state === 'mixed' && <IconDash />}
    </button>
  );
}

function SourceRow({ r, ticked, open, onTick, onOpen }: { r: ExtensionAdminRow; ticked: boolean; open: boolean; onTick: () => void; onOpen: () => void }) {
  let tickState: TickState = 'false';
  if (ticked) tickState = 'true';
  return (
    <div className={`adm-src-row is-${r.state}`} role="listitem">
      <Tick state={tickState} label={r.name} onClick={onTick} />
      <button type="button" className="adm-src-open" aria-expanded={open} onClick={onOpen}>
        <span className="adm-src-t">
          <b>{r.name}</b>
          <span className="adm-chips">
            <span className="adm-chip">{r.lang}</span>
            {r.adult && <span className="adm-chip">18+</span>}
          </span>
          <span className="adm-dim">{factsOf(r)}</span>
        </span>
        <TrialDots r={r} />
        <span className="adm-src-state">{STATE_WORDS[r.state]}</span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div key="more" className="adm-fold adm-src-more" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={springs.snappy}>
            <SourceMore r={r} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Its trial, a square a step: passed filled, failed red, not reached empty. */
function TrialDots({ r }: { r: ExtensionAdminRow }) {
  const steps = r.trial?.steps ?? [];
  let said = 'Not tried';
  if (r.trial && r.trial.ok) said = 'Every step worked';
  if (r.trial && !r.trial.ok) {
    const failed = steps.find((s) => !s.ok);
    if (failed) said = `Stopped at ${STEP_WORDS[failed.step].toLowerCase()}`;
  }
  return (
    <span className="adm-trial" role="img" aria-label={said}>
      {TRIAL_STEPS.map((step) => <i key={step} className={dotClassOf(steps.find((s) => s.step === step))} />)}
    </span>
  );
}

function dotClassOf(s: TrialStepResult | undefined): string | undefined {
  if (!s) return undefined;
  if (s.ok) return 'is-ok';
  return 'is-bad';
}

/** Its trial step by step, and what readers said asking for it. */
function SourceMore({ r }: { r: ExtensionAdminRow }) {
  const asks = r.asks.filter((a) => a.note.trim());
  return (
    <div className="adm-src-b">
      {r.trial && (
        <div className="adm-src-trial">
          <Label>{`Tried ${ago(r.trial.at)}`}</Label>
          <dl>
            {r.trial.steps.map((s) => (
              <div key={s.step} className={s.ok ? undefined : 'is-bad'}>
                <dt>{STEP_WORDS[s.step]}</dt>
                <dd>{`${(s.ms / 1000).toFixed(1)} s`}</dd>
                {s.said && <dd>{s.said}</dd>}
              </div>
            ))}
          </dl>
        </div>
      )}
      {asks.length > 0 && (
        <ul className="adm-src-asks">
          {asks.map((a) => (
            <li key={a.at}>
              <p>{a.note}</p>
              <span className="adm-dim">{ago(a.at)}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="adm-dim adm-src-pkg">{r.pkg}</p>
    </div>
  );
}

function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
