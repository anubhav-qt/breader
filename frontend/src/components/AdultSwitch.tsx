import { useId } from 'react';

const base = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;

/** "18+" in the header icons' line; the 1 and the 8 stand the same height. */
function Glyph() {
  return (
    <>
      <path d="M2.75 8.4 5.05 6.6v10.8" />
      <circle cx="11.05" cy="9.1" r="2.5" />
      <circle cx="11.05" cy="14.5" r="2.9" />
      <path d="M16.45 12h4.8M18.85 9.6v4.8" />
    </>
  );
}

/** Off: a slash across, as on a muted speaker, with a gap cut round it so it reads clear. */
function Slashed() {
  const id = useId();
  return (
    <svg {...base}>
      <mask id={id}>
        <rect width="24" height="24" fill="#fff" stroke="none" />
        <path d="M4 4 20 20" stroke="#000" strokeWidth={5} />
      </mask>
      <g mask={`url(#${id})`}>
        <Glyph />
      </g>
      <path d="M4 4 20 20" />
    </svg>
  );
}

/** An 18+ switch in the header (Personal, Shared and Public's, or Browse's): 18+ manga show while it's on, slashed while off. */
export function AdultSwitch({ on, onFlip }: { on: boolean; onFlip: () => void }) {
  let title = 'Show 18+ manga';
  let icon = <Slashed />;
  if (on) {
    title = 'Hide 18+ manga';
    icon = (
      <svg {...base}>
        <Glyph />
      </svg>
    );
  }
  return (
    <button type="button" className="btn btn-ghost hdr-icon" aria-pressed={on} aria-label="18+" title={title} onClick={onFlip}>
      {icon}
    </button>
  );
}
