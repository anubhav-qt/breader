import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { MarkerExit } from '@breader/shared/health';
import { log } from '../log.ts';

/*
 * Node's report of the AI marker's fatal error (--report-on-fatalerror): how full its heap was,
 * and the code it was in, which an out-of-memory crash mostly can't say ("Unavailable.").
 * The report is deleted once it's read. It has no environment in it (--report-exclude-env).
 */

type Found = Pick<MarkerExit, 'heap' | 'stack'>;

interface Report {
  javascriptHeap?: { usedMemory?: unknown; memoryLimit?: unknown };
  javascriptStack?: { stack?: unknown };
}

/** How many lines of the code it was in are kept, and how long each may be. */
const STACK_KEPT = 10;
const STACK_LINE_KEPT = 300;

const inMb = (bytes: number) => Math.round(bytes / 2 ** 20);

/** What a report says, from its JSON: nothing when it can't be read. */
export function readReport(text: string): Found {
  const out: Found = {};
  let report: Report | null;
  try {
    report = JSON.parse(text);
  } catch {
    return out;
  }
  const used = report?.javascriptHeap?.usedMemory;
  const limit = report?.javascriptHeap?.memoryLimit;
  if (typeof used === 'number' && typeof limit === 'number') out.heap = { usedMb: inMb(used), limitMb: inMb(limit) };
  const stack = report?.javascriptStack?.stack;
  if (!Array.isArray(stack)) return out;
  const lines = stack.filter((line): line is string => typeof line === 'string' && !line.startsWith('Unavailable'));
  if (lines.length) out.stack = lines.slice(0, STACK_KEPT).map((line) => line.slice(0, STACK_LINE_KEPT));
  return out;
}

/** The reports in `dir`, oldest first: Node names them by date, then time. None when there's no such folder. */
function reportsIn(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => name.startsWith('report.') && name.endsWith('.json')).sort();
  } catch {
    return [];
  }
}

/** Makes the folder Node writes its reports in. */
export function makeReports(dir: string) {
  try {
    mkdirSync(dir, { recursive: true });
  } catch (err) {
    log.warn({ err }, 'could not make the folder for the AI marker’s crash reports');
  }
}

/** Reads the crash's report in `dir` and deletes every one there. Never throws: the crash is said without it. */
export function takeReport(dir: string): Found {
  const names = reportsIn(dir);
  let found: Found = {};
  try {
    const latest = names[names.length - 1];
    if (latest) found = readReport(readFileSync(join(dir, latest), 'utf8'));
    for (const name of names) rmSync(join(dir, name));
  } catch (err) {
    log.warn({ err }, 'could not read the AI marker’s crash report');
  }
  return found;
}
