import { IconCheck, IconDownload, IconRetry } from '../../components/icons';
import type { KeepState } from './keep';

/** The ring's length, for a radius of 10. */
const ROUND = 2 * Math.PI * 10;

/** A ring round the stop square: dotted while it waits, filling as it comes. */
function Progress({ share }: { share: number | null }) {
  let fill = null;
  if (share !== null) {
    fill = <circle className="mds-dl-fill" cx="12" cy="12" r="10" strokeDasharray={ROUND} strokeDashoffset={ROUND * (1 - share)} />;
  }
  return (
    <>
      <svg className="mds-dl-ring" viewBox="0 0 24 24" aria-hidden="true">
        <circle className="mds-dl-track" cx="12" cy="12" r="10" />
        {fill}
      </svg>
      <span className="mds-dl-stop" aria-hidden="true" />
    </>
  );
}

interface Props {
  keep: KeepState;
  /** The chapter's label, for screen readers: "Ch. 12". */
  label: string;
  disabled?: boolean;
  /** Told whether it came from the keyboard, so a message's Undo can take the focus. */
  onClick: (fromKeyboard: boolean) => void;
}

/**
 * A chapter row's download button, beside it: an arrow, a ring filling while it comes (a tap
 * stops it), a tick once kept (a tap removes it), or a try again when it didn't come.
 */
export function KeepButton({ keep, label, disabled, onClick }: Props) {
  let title = `Download ${label}`;
  let inner = <IconDownload />;
  if (keep.state === 'waiting') {
    title = `Stop downloading ${label}`;
    inner = <Progress share={null} />;
  } else if (keep.state === 'going') {
    title = `Stop downloading ${label}`;
    inner = <Progress share={keep.share} />;
  } else if (keep.state === 'done') {
    title = `Remove ${label}’s download`;
    inner = <IconCheck />;
  } else if (keep.state === 'failed') {
    title = `Try downloading ${label} again`;
    inner = <IconRetry />;
  }
  return (
    <button type="button" className={`mds-dl is-${keep.state}`} title={title} aria-label={title} disabled={disabled} onClick={(e) => onClick(e.detail === 0)}>
      {inner}
    </button>
  );
}
