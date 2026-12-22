import { Logo } from './Logo';
import './app-stopped.css';

/** The library, on a page loaded afresh: whatever broke the app may still be in this one. */
function openLibrary() {
  window.history.replaceState(null, '', window.location.pathname);
  window.location.reload();
}

/** All that shows when the app itself broke. */
export function AppStopped() {
  return (
    <main className="stopped">
      <Logo />
      <button type="button" className="btn btn-quiet" onClick={openLibrary}>Library</button>
    </main>
  );
}
