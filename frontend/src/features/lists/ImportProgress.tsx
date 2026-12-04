import { useImport } from './importState';
import './lists.css';

/** How far a list's import has got, "12 / 48", above the wall while it comes in. */
export function ImportProgress() {
  const { running, total, done } = useImport();
  if (!running || total === 0) return null;
  const width = `${Math.round((done / total) * 100)}%`;
  return (
    <div className="il-progress" role="status">
      <div className="il-bar" aria-hidden="true"><span style={{ width }} /></div>
      <span>{`${done} / ${total}`}</span>
    </div>
  );
}
