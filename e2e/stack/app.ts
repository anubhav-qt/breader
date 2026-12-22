import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { API, BUILT_APP, FILES, ROOT, WEB_PORT } from './places.ts';

/* The app as readers get it: built, then served as files, so its service worker runs too. */

const frontend = path.join(ROOT, 'frontend');
const vite = path.join(ROOT, 'node_modules/.bin/vite');
// Only what the page's security policy lets it reach: the API, and the store books are uploaded to.
const env = { ...process.env, VITE_API_SERVERS: API, VITE_API_STANDBY: '', VITE_API_JSON_ONLY: '', VITE_PAGES_URL: '', VITE_SENTRY_DSN: '', VITE_FILES_URL: FILES };

const built = spawnSync(vite, ['build', '--outDir', BUILT_APP, '--emptyOutDir', '--logLevel', 'error'], { cwd: frontend, env, stdio: 'inherit' });
if (built.status !== 0) process.exit(1);

const app = spawn(vite, ['preview', '--outDir', BUILT_APP, '--host', 'localhost', '--port', WEB_PORT, '--strictPort'], { cwd: frontend, env, stdio: 'inherit' });
app.on('exit', (code) => process.exit(code ?? 1));
process.on('SIGTERM', () => app.kill('SIGTERM'));
process.on('SIGINT', () => app.kill('SIGINT'));
