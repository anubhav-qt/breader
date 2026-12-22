/*
 * Postgres turns down text holding \u0000, and JSON holding half of an emoji (a string cut in the
 * middle of one). So whatever browsers send (readJson, lib/errors.ts) and what the worker's jobs
 * note (jobs/runs.ts) is cleaned first.
 */

/** Text Postgres takes: half an emoji becomes �, and \u0000 goes. */
export function cleanText(text: string): string {
  return text.toWellFormed().replaceAll('\u0000', '');
}

/** One value inside jsonFor's JSON: a string cleaned, an object's keys cleaned. */
function cleanValue(value: unknown): unknown {
  if (typeof value === 'string') return cleanText(value);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) out[cleanText(key)] = inner;
  return out;
}

/** A value as JSON that Postgres takes: every string and key in it cleaned (cleanText). */
export function jsonFor(value: unknown): string {
  return JSON.stringify(value ?? null, (_key, inner: unknown) => cleanValue(inner));
}

/** How JSON writes a \u0000 or half an emoji. A whole emoji may be written so too, as its two halves. */
const MAY_NEED_CLEANING = /\\u(0000|d[89a-f])/i;

/** Reads JSON a browser sent, every string and key in it cleaned (cleanText). */
export function parseClean(json: string): unknown {
  const value: unknown = JSON.parse(json);
  if (!MAY_NEED_CLEANING.test(json)) return value;
  return JSON.parse(jsonFor(value));
}
