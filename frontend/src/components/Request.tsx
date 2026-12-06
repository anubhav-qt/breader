import type { Elements } from '../lib/elements';
import '../features/add/addTo.css';
import './request.css';

interface Props {
  /** What's asked for, said on the field: "Request a Source". */
  label: string;
  value: string;
  maxLength: number;
  /** Request is lit: the name typed can be asked for. */
  canAsk: boolean;
  /** An ask is on its way. */
  asking: boolean;
  onChange: (value: string) => void;
  onAsk: () => void;
  onFocus?: () => void;
  /** Under the field: names to pick from, where there are some. */
  children?: Elements;
}

/**
 * A name typed to ask the owner for something, at a sheet's foot: Browse's Sources
 * (manga/SourcesPicker.tsx) and Settings' Connect Trackers (lists/ConnectSync.tsx).
 */
export function RequestField({ label, value, maxLength, canAsk, asking, onChange, onAsk, onFocus, children }: Props) {
  let look = 'btn-quiet';
  if (canAsk) look = 'btn-primary';
  return (
    <form className="rq-ask" onSubmit={(e) => { e.preventDefault(); onAsk(); }}>
      <div className="at-new">
        <input
          value={value}
          maxLength={maxLength}
          placeholder={label}
          aria-label={label}
          autoComplete="off"
          spellCheck={false}
          onFocus={onFocus}
          onChange={(e) => onChange(e.target.value)}
        />
        <button type="submit" className={`btn ${look}`} disabled={!canAsk || asking}>Request</button>
      </div>
      {children}
    </form>
  );
}

/** Beside a name asked for: the owner hasn't said yet. */
export function RequestedTag() {
  return <span className="rq-tag">Requested</span>;
}
