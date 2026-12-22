/*
 * What a run is asked for. An option no one knows is refused: a gate with its name spelt wrong
 * would pass everything.
 */

export interface Options {
  /** One case, by its id. */
  only?: string;
  runs: number;
  /** Keeps the results as results/<name>.json. */
  save?: string;
  /** Results to compare with. */
  against?: string;
  maxCalls?: number;
  /** A pretend model in place of the real one, always right or always wrong. */
  pretend?: 'right' | 'wrong';
}

const RUNS = 3;
const NAMES = ['only', 'runs', 'save', 'against', 'max-calls', 'pretend'];

function wholeNumber(name: string, value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} takes a whole number from 1, not "${value}"`);
  return n;
}

function pretendOf(value: string): 'right' | 'wrong' {
  if (value === 'right' || value === 'wrong') return value;
  throw new Error(`--pretend is right or wrong, not "${value}"`);
}

export function readOptions(argv: string[]): Options {
  const given = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i].replace(/^--/, '');
    if (!argv[i].startsWith('--') || !NAMES.includes(name)) throw new Error(`No option ${argv[i]}. There are --${NAMES.join(', --')}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
    given.set(name, value);
  }
  const out: Options = { runs: RUNS, only: given.get('only'), save: given.get('save'), against: given.get('against') };
  const runs = given.get('runs');
  if (runs) out.runs = wholeNumber('runs', runs);
  const maxCalls = given.get('max-calls');
  if (maxCalls) out.maxCalls = wholeNumber('max-calls', maxCalls);
  const pretend = given.get('pretend');
  if (pretend) out.pretend = pretendOf(pretend);
  if (out.save && !/^[\w.-]+$/.test(out.save)) throw new Error('--save takes a plain name, kept in results/');
  if (out.only && out.save) throw new Error('--save keeps a whole run: leave out --only');
  return out;
}
