#!/usr/bin/env node
/*
 * Writes the npm part of THIRD_PARTY.md: every package the app, the server and the marker depend
 * on, and what those bring, by the licence each package.json states. The two lockfiles carry it for
 * nearly all of them; for the rest it reads the installed package, so run npm ci first, here and in ai/.
 *
 *   node frontend/scripts/thirdParty.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const START = '<!-- npm: start -->';
const END = '<!-- npm: end -->';
const NOT_STATED = 'not stated here';

/** Where `name` is found from the package at `from`, looking up the folders as Node does. */
function placeOf(packages, from, name) {
  let folder = from;
  while (true) {
    const place = folder === '' ? `node_modules/${name}` : `${folder}/node_modules/${name}`;
    if (packages[place]) return place;
    if (folder === '') return null;
    const up = folder.lastIndexOf('/node_modules/');
    folder = up === -1 ? '' : folder.slice(0, up);
  }
}

/** Whether a package built for some machines only has a build for the image's: Debian, on x64 or arm64. */
function fitsImage(name, found) {
  if (found.os && !found.os.includes('linux')) return false;
  // Alpine's builds: the lockfile says so only in their names.
  if (name.includes('musl')) return false;
  if (found.cpu && !found.cpu.includes('x64') && !found.cpu.includes('arm64')) return false;
  return true;
}

/**
 * Every package the one at `start` needs to run, by name, with its licences. Breader's own are left out.
 * `installed` says the licence of a package the lockfile gives none for.
 */
export function packagesOf(lock, start, installed = () => undefined) {
  const packages = lock.packages;
  const found = new Map();
  const seen = new Set([start]);
  const waiting = [start];
  while (waiting.length > 0) {
    const from = waiting.pop();
    const needs = { ...packages[from].dependencies, ...packages[from].optionalDependencies };
    for (const name of Object.keys(needs)) {
      let place = placeOf(packages, from, name);
      if (place === null || !fitsImage(name, packages[place])) continue;
      const isOurs = packages[place].link === true;
      if (isOurs) place = packages[place].resolved;
      if (seen.has(place)) continue;
      seen.add(place);
      waiting.push(place);
      if (isOurs) continue;
      const licences = found.get(name) ?? new Set();
      licences.add(packages[place].license ?? installed(place) ?? NOT_STATED);
      found.set(name, licences);
    }
  }
  return found;
}

/** The list: a heading for each licence, the one with the most packages first, its packages A to Z. */
export function listOf(found) {
  const byLicence = new Map();
  for (const [name, licences] of found) {
    for (const licence of licences) {
      const names = byLicence.get(licence) ?? [];
      names.push(name);
      byLicence.set(licence, names);
    }
  }
  const groups = [...byLicence].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  return groups.map(([licence, names]) => `- **${licence}** (${names.length}): ${names.sort().join(', ')}`).join('\n');
}

/** `page` with what's between the two marks replaced by `text`. */
export function withList(page, text) {
  const start = page.indexOf(START);
  const end = page.indexOf(END);
  if (start === -1 || end < start) throw new Error(`THIRD_PARTY.md has lost its marks: ${START} and ${END}`);
  return `${page.slice(0, start + START.length)}\n${text}\n${page.slice(end)}`;
}

function write() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const readLock = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'));
  const licenceIn = (folder) => (place) => JSON.parse(readFileSync(join(root, folder, place, 'package.json'), 'utf8')).license;
  const main = readLock('package-lock.json');
  const parts = [
    ['The app', packagesOf(main, 'frontend', licenceIn(''))],
    ['The server', packagesOf(main, 'server', licenceIn(''))],
    ['The marker', packagesOf(readLock('ai/package-lock.json'), '', licenceIn('ai'))],
  ];
  const text = parts.map(([title, found]) => `\n### ${title}\n\n${listOf(found)}`).join('\n');
  const file = join(root, 'THIRD_PARTY.md');
  writeFileSync(file, withList(readFileSync(file, 'utf8'), `${text}\n`));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) write();
