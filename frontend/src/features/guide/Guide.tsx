import { useMemo, useRef, useState } from 'react';
import { Modal } from '../../components/Modal';
import { IconSearch } from '../../components/icons';
import { capsOf, useBindings } from '../keys/bindings';
import { FEATURES, GROUPS, type Feature, type Go } from './list';
import { forgetTold, setTips, useGuideKept } from './seen';
import './guide.css';

/*
 * The guide: everything Breader does, each in a line with where it's found, grouped, with a box to
 * find one by a word. What came since it was last opened is New, at the top. Some have Show me,
 * which goes there. Then the switch for tips. The keys are Settings' own (features/keys).
 */

interface Props {
  /** When it was last opened, before this time: what came since is New. */
  seenAt: number;
  /** What it looks for as it opens. */
  initial?: string;
  /** Goes where a feature is; absent for what can't be gone to from here just now. */
  go: (g: Go) => (() => void) | undefined;
  onClose: () => void;
}

const hasMouse = () => typeof window !== 'undefined' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

export function Guide({ seenAt, initial = '', go, onClose }: Props) {
  const [q, setQ] = useState(initial);
  const bar = useRef<HTMLDivElement>(null);
  // A new search starts at the top of what it finds.
  const find = (text: string) => {
    setQ(text);
    bar.current?.closest('.modal')?.scrollTo({ top: 0 });
  };
  const kept = useGuideKept();
  const mouse = useMemo(hasMouse, []);
  const all = useMemo(() => FEATURES.filter((f) => !f.mouse || mouse), [mouse]);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (text: string) => words.every((w) => text.toLowerCase().includes(w));
  const bindings = useBindings();
  const caps = (f: Feature) => capsOf(bindings, f.keys ?? []);
  const shown = words.length ? all.filter((f) => hit(`${f.name} ${f.what} ${f.where} ${f.group} ${caps(f).join(' ')} ${f.also ?? ''}`)) : all;
  const fresh = shown.filter((f) => f.since !== undefined && f.since > seenAt);

  const row = (f: Feature, isNew: boolean) => {
    const run = f.go ? go(f.go) : undefined;
    const keys = caps(f);
    return (
      <li key={f.id} className="gd-item">
        <div className="gd-text">
          <b className="gd-name">
            <span>{f.name}</span>
            {isNew && <span className="gd-new">New</span>}
          </b>
          <span className="gd-what">{f.what}</span>
          <span className="gd-where">
            <span>{f.where}</span>
            {keys.length > 0 && <span className="gd-keys">{keys.map((k) => <kbd key={k}>{k}</kbd>)}</span>}
          </span>
        </div>
        {run && (
          <button type="button" className="btn btn-quiet gd-go" onClick={() => { onClose(); run(); }}>
            Show me
          </button>
        )}
      </li>
    );
  };

  return (
    <Modal title="Guide" onClose={onClose} width={640} className="gd">
      <div className="gd-bar" ref={bar}>
        <label className="gd-find">
          <IconSearch />
          <input
            type="search"
            value={q}
            onChange={(e) => find(e.target.value)}
            placeholder="Find what Breader does"
            aria-label="Find in the guide"
            spellCheck={false}
            autoComplete="off"
          />
        </label>
      </div>

      {fresh.length > 0 && (
        <section className="gd-group is-new" aria-labelledby="gd-new">
          <h3 id="gd-new">New since you last looked</h3>
          <ul>{fresh.map((f) => row(f, true))}</ul>
        </section>
      )}

      {GROUPS.map((g) => {
        const list = shown.filter((f) => f.group === g && !fresh.includes(f));
        if (!list.length) return null;
        const id = `gd-${g.replace(/\W+/g, '-').toLowerCase()}`;
        return (
          <section key={g} className="gd-group" aria-labelledby={id}>
            <h3 id={id}>{g}</h3>
            <ul>{list.map((f) => row(f, false))}</ul>
          </section>
        );
      })}

      {!shown.length && <p className="gd-none">Nothing called that. Try another word.</p>}

      <div className="gd-tips">
        <span className="gd-tips-text">
          <b id="gd-tips">Tips</b>
          <span>A short tip now and then, each once, and a dot on settings when there’s something new.</span>
        </span>
        <button type="button" className="switch" role="switch" aria-checked={kept.tips} aria-labelledby="gd-tips" onClick={() => setTips(!kept.tips)} />
      </div>
      {kept.told.length > 0 && (
        <button type="button" className="login-link gd-again" onClick={forgetTold}>Show the tips again</button>
      )}
    </Modal>
  );
}
