#!/usr/bin/env node
/*
 * Writes docs/api.md, every address the API answers, read from the server's own code: where app.ts
 * mounts each file of routes, and the routes in it. After adding or taking out a route:
 *
 *   node frontend/scripts/apiList.mjs
 *
 * The app's tests fail while the list is behind (apiList.test.ts).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
export const FILE = join(root, 'docs/api.md');

/** A route being added: `r.get('/path'`, or `app.on(['GET', 'POST'], '/path'`. */
const ROUTE = /\b(?:r|app)\.(get|post|put|patch|delete|all|on)\(\s*(?:\[([^\]]*)\],\s*)?'([^']+)'/g;
/** The same with whatever comes after, to notice one written in a way ROUTE doesn't read. */
const ANY_ROUTE = /\b(?:r|app)\.(?:get|post|put|patch|delete|all|on)\(/g;
/** What a part of a path must look like: the `{[0-9]{1,4}}` of `:n{[0-9]{1,4}}`. */
const SHAPE = /\{(?:[^{}]|\{[^{}]*\})*\}/g;

/** The routes in a file's text, in its order: each one's method and its path after `prefix`. */
export function routesIn(text, prefix) {
  const routes = [];
  for (const [, verb, methods, path] of text.matchAll(ROUTE)) {
    let method = verb.toUpperCase();
    if (verb === 'all') method = 'any';
    if (verb === 'on') method = methods.replaceAll("'", '');
    routes.push({ method, path: prefix + path.replaceAll(SHAPE, '') });
  }
  const written = text.match(ANY_ROUTE) ?? [];
  if (written.length !== routes.length) throw new Error(`${written.length} routes are written here, ${routes.length} could be read`);
  return routes;
}

/** Each file of routes app.ts mounts, in its order, and what its paths start with. */
export function mountsIn(app) {
  const files = new Map();
  for (const [, name, file] of app.matchAll(/import \{ (\w+) \} from '\.\/(routes\/[\w-]+\.ts)'/g)) files.set(name, file);
  const mounts = [];
  for (const [, at, name] of app.matchAll(/app\.route\('([^']+)', (\w+)\(/g)) {
    const file = files.get(name);
    if (!file) throw new Error(`app.ts mounts ${name}, but its file wasn't found`);
    mounts.push({ file, prefix: at === '/' ? '' : at });
  }
  return mounts;
}

/** The whole page. */
export function page() {
  const read = (file) => readFileSync(join(root, 'server/src', file), 'utf8');
  const app = read('app.ts');
  const parts = [{ file: 'app.ts', prefix: '' }, ...mountsIn(app)];
  const lists = parts.map(({ file, prefix }) => {
    const rows = routesIn(read(file), prefix).map((r) => `- ${r.method} \`${r.path}\``);
    return `## server/src/${file}\n\n${rows.join('\n')}\n`;
  });
  const top = `# The API's addresses

Every address the API answers, by the file that answers it. What each takes and gives is in that file, and in \`shared/src/\`.
Made by a script, never by hand: \`node frontend/scripts/apiList.mjs\`.
`;
  return [top, ...lists].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(FILE, page());
