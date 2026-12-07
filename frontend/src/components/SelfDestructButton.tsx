import { useEffect, useRef, useState } from 'react';

interface SelfDestructButtonProps {
  on: boolean;
  onToggle: (next: boolean) => Promise<void>;
}

/** Tactile red admin toggle button placed on the Health tab. */
export function SelfDestructButton({ on, onToggle }: SelfDestructButtonProps) {
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<boolean | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    setPending(null);
  }, [on]);

  const shown = pending === null ? on : pending;

  async function press() {
    if (inFlight.current) return;
    inFlight.current = true;
    const next = !shown;
    setBusy(true);
    setPending(next);
    try {
      await onToggle(next);
    } catch {
      setPending(null);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="adm-card adm-sd" aria-label="Self-Destruct">
      <span className="adm-sd-title">Self-Destruct</span>
      <div className="adm-sd-housing">
        <button
          type="button"
          className="adm-sd-btn"
          aria-pressed={shown}
          aria-label="Self-Destruct"
          disabled={busy}
          onClick={() => void press()}
        >
          <span className="adm-sd-cap">{shown ? 'ON' : 'OFF'}</span>
        </button>
      </div>
      <span className="adm-sd-warn">DO NOT PRESS</span>
    </section>
  );
}
