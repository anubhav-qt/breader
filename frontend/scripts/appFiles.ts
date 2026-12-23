/*
 * Writes the app's list of files into the build, /assets/files-<hash>.json, and names it in the
 * app's page. The service worker (public/sw.js) reads it to keep the whole app for offline: the
 * reader, the parsers and the voice's code are loaded only when wanted, so the page names none of them.
 */
import { createHash } from 'node:crypto';
import type { Plugin, Rollup } from 'vite';

type Bundle = Rollup.OutputBundle;

/** An entry's files: its own, and every one it loads at once or later, with their styles. */
function reachedFrom(bundle: Bundle, entry: string): Set<string> {
  const reached = new Set<string>();
  const waiting = [entry];
  while (waiting.length > 0) {
    const name = waiting.pop()!;
    if (reached.has(name)) continue;
    reached.add(name);
    const file = bundle[name];
    if (file?.type !== 'chunk') continue;
    waiting.push(...file.imports, ...file.dynamicImports);
    waiting.push(...(file.viteMetadata?.importedCss ?? []), ...(file.viteMetadata?.importedAssets ?? []));
  }
  return reached;
}

/** What only some PDFs need (src/books/pdfFiles.ts), kept once one asks: 170 files are too many to fetch ahead. */
const FOR_SOME_PDFS = /\.(bcmap|pfb)$/;

/**
 * The files of the app, leaving out those only the other pages use (the admin page, the logins).
 * Workers and typefaces are no entry's in the bundle, so whatever isn't known to be another page's
 * is the app's.
 */
export function appFiles(bundle: Bundle, appEntry: string): string[] {
  const entries = Object.values(bundle).filter((file) => file.type === 'chunk' && file.isEntry);
  const app = entries.find((file) => file.type === 'chunk' && file.name === appEntry);
  if (!app) throw new Error(`The build has no ${appEntry} entry.`);
  const ofApp = reachedFrom(bundle, app.fileName);
  const ofOthers = new Set<string>();
  for (const entry of entries) {
    if (entry === app) continue;
    for (const name of reachedFrom(bundle, entry.fileName)) ofOthers.add(name);
  }
  return Object.keys(bundle)
    .filter((name) => name.startsWith('assets/') && !name.endsWith('.map'))
    .filter((name) => !FOR_SOME_PDFS.test(name))
    .filter((name) => ofApp.has(name) || !ofOthers.has(name))
    .map((name) => `/${name}`)
    .sort();
}

export const appFilesList = (): Plugin => ({
  name: 'breader-app-files',
  // After Vite's own, which write the pages and the styles into the build.
  enforce: 'post',
  generateBundle: {
    order: 'post',
    handler(_, bundle) {
      const page = bundle['index.html'];
      if (page?.type !== 'asset') return this.error('The build has no index.html to name the app’s files in.');
      const list = JSON.stringify(appFiles(bundle, 'main'));
      const hash = createHash('sha256').update(list).digest('hex').slice(0, 8);
      const fileName = `assets/files-${hash}.json`;
      this.emitFile({ type: 'asset', fileName, source: list });
      page.source = String(page.source).replace('</head>', `  <meta name="app-files" content="/${fileName}" />\n  </head>`);
    },
  },
});
