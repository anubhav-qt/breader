import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Balancer } from './balancer.ts';
import { castLang, castVoices } from './casting.ts';
import { castText, context, isCastLine, keptParts, LADDER, marksLedger as ledger, marksLedgerFile as ledgerFile, mergeCast, mins, notesDone, packBy, PRIMARY, renameIds, text } from './kimi.ts';
import { forModel, mend, mendPart, onOneLine, readMarks, withFixes, without, withoutDoubt } from './marks.ts';
import { AI, blockAt, bookDir, count, inPart, loadBook, loadQueue, partName, posText, writeJson, writeText, type Book } from './lib.ts';
import { stopIfStopped } from './jobs.ts';
import type { Msg } from './nim.ts';
import { packBook } from './pack.ts';
import { validate } from './validate.ts';

/*
 * Voice marks by a model through NVIDIA's free API: the same work as procedure.md, part 4, steps 3
 * to 5, after research (step 2), whether Antigravity did it by hand or cast.ts read the cast from
 * the book. Each call gets the rules, the whole book, research.md, the cast so far and the
 * previous part's marks if there are any, and answers with a part's marks plus any new people.
 * Every part goes at once, since the whole book is there to read. Then check, and calls that answer
 * with only what's missing or wrong, a few parts each, again and again while each round leaves less;
 * what's left then is closed in code (closePart), never failing the book. Kimi K3 marks the
 * parts; Nemotron 3 Ultra takes over only while it's down, and its parts are marked again by Kimi
 * before the book is packed. Who marked each part is kept in marked-by.json. Nothing it prints
 * has the book's text in it.
 */

const PROC = readFileSync(join(AI, 'procedure.md'), 'utf8');
const between = (from: string, to: string) => PROC.slice(PROC.indexOf(from), PROC.indexOf(to));
const RULES = [between('## 5. Voice marks', '## 6. Revisit notes'), between('### 7.1 The text files', '### 7.3 `cast.json`')].join('\n').trim();

const SYSTEM = `You mark who speaks every line of a novel, one part at a time, so the Breader e-reader can read it aloud with two voices, one male and one female. Listeners never see the marks, they only hear them, and a wrong voice on a line is heard by everyone. Accuracy matters more than speed.

You get the marking rules, the whole book, the book's research notes, the cast so far, the previous part's marks (done already), and the part to mark.

The whole book is there so anything in it can settle who speaks a line. What it can't change is how a line sounds: a person sounds the way the reader believes at that line, and a voice the reader can't identify yet keeps an unknown id until the reveal (rules 5.2 and 5.4).

Answer with the marks file for the part and nothing else: no commentary, no code fences. After the marks, add one line for each person who isn't in the cast yet:
cast gate-guard M | A guard at the north gate | Guards the north gate | 7:22 "he"
That is the id, the voice (M, F or N), then name | role | evidence, where evidence is the paragraph where the book shows their gender, or where you know it from. Put minor after the voice for someone with only a line or two. Use the cast's id whenever the person is in it already. If a reveal changes how someone sounds, add a line at the reveal's paragraph:
change masked-knight 40:12 F | Unmasks as a woman
The app shows listeners each person's name, but only the name the book has given them by where they are, so pin names where the book gives them. For each person who first appears in this part, and each time the book first calls someone by a new name here (a name for someone known only by description, a surname, a title, a true identity), add a line at that paragraph with the name as the book has it there:
name gate-guard 7:20 | the guard
name masked-knight 40:12 | Rhaegar
You can't write research.md, so where the rules say to write why you're unsure, just add the ?.

# Rules

${RULES}`;

/** A line a marks answer has: a mark, the narrator, a rest, a comment, a cast line, or a fix's part heading. */
const MARK_LINE = /^(\d+:\d+|narrator\b|rest\b|#|cast\s|change\s|=+\s*part\s)/i;
/** A mark is a short line: a longer one that starts like one is something else. */
const LONGEST_MARK = 300;
/** How much of an answer, in characters, comes in before it can be called garbled. */
const JUDGED_FROM = 2000;

/**
 * Why an answer isn't marks, or null when it is: most of its lines have to be lines a marks
 * answer has. Now and then Kimi K3 answers a part with thousands of tokens of nonsense in every
 * script, so an answer is judged as it comes in (nim.ts), and one like that is stopped and asked
 * again (balancer.ts).
 */
export function garbled(text: string, whole: boolean): string | null {
  const lines = text.split(/\r?\n/);
  // The last line may not be finished yet.
  if (!whole) lines.pop();
  let chars = 0;
  let all = 0;
  let marks = 0;
  for (const raw of lines) {
    const line = raw.trim().replace(/^[-*]\s+/, '');
    if (!line || /^```/.test(line)) continue;
    chars += line.length;
    all++;
    if (MARK_LINE.test(line) && line.length <= LONGEST_MARK) marks++;
  }
  if (!whole && chars < JUDGED_FROM) return null;
  if (marks * 2 >= all) return null;
  return `a garbled answer: ${marks} of its ${all} lines read as marks`;
}

export const marksFile = (book: Book, n: number) => join(bookDir(book.key), 'marks', `${partName(n)}.txt`);

/** What markBook is doing for each book, by key, once its parts are marked: for the marker's live view. */
export const stageOf = new Map<string, string>();

/** An answer split into the marks file and the cast, change and name lines. */
function split(answer: string) {
  const marks: string[] = [];
  const cast: string[] = [];
  for (const raw of answer.split(/\r?\n/)) {
    const t = raw.trim().replace(/^[-*]\s+(?=\d|narrator|rest)/, '');
    if (!t || /^```/.test(t)) continue;
    if (isCastLine(t)) cast.push(t);
    else marks.push(t);
  }
  return { marks: `${marks.join('\n')}\n`, cast };
}

/** check's errors that are about part n, or the cast. */
function errorsFor(book: Book, n: number): string[] {
  const name = `marks/${partName(n)}.txt`;
  return validate(book, false, [n]).errors.filter((e) => e.startsWith(name) || e.startsWith('cast.json') || (e.startsWith('not in cast.json') && e.includes(name)));
}

/** How much is wrong with part n's marks: its errors, and each quote with no mark. */
function wrongIn(book: Book, n: number): number {
  const missing = readMarks(book, [n]).missing.length;
  return errorsFor(book, n).length + missing;
}

/** The numbers of part n's lines that can't be used, with the error each has. */
function badLines(book: Book, n: number): Map<number, string> {
  const at = new RegExp(`^marks/${partName(n)}\\.txt:(\\d+): (.*)$`);
  const bad = new Map<number, string>();
  for (const e of errorsFor(book, n)) {
    const m = e.match(at);
    if (m) bad.set(Number(m[1]), m[2]);
  }
  return bad;
}

/** Writes part n's marks without the lines that can't be used. Returns how many went. */
function takeOut(book: Book, n: number): number {
  const file = marksFile(book, n);
  const bad = [...badLines(book, n).keys()];
  if (bad.length) writeText(file, without(readFileSync(file, 'utf8'), bad));
  return bad.length;
}

/** The speakers in part n's marks who aren't in the cast, with the lines they have: "merus (line 26)". */
function strangers(book: Book, n: number): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const e of errorsFor(book, n)) {
    const m = e.match(/^not in cast\.json: (\S+) \(marks\/\d+\.txt:(\d+)\)$/);
    if (m) out.set(m[1], [...(out.get(m[1]) ?? []), Number(m[2])]);
  }
  return out;
}

/** The parts of `ns` with errors in their marks, of those that have any. */
function withErrors(book: Book, ns: number[]): number[] {
  return ns.filter((n) => existsSync(marksFile(book, n)) && errorsFor(book, n).length);
}

/**
 * The quotes a part's marks have to have, by their numbers: left to find them itself, a model
 * missed 1 in 8 of a long book's and numbered others that aren't there.
 */
export function quotesAsked(ids: string[]): string {
  if (!ids.length) return '# Its quotes\n\nThis part has no numbered quotes. Any speech in it is marked by its exact words, or "12:7 whole elena" when a whole paragraph is one line of speech.';
  return `# Its quotes\n\nThis part has ${ids.length} numbered quotes, and no others. Each gets its own line, a speaker or -, with its number just as it is here:\n${ids.join(', ')}`;
}

/** What the model gets to mark part n, the book cut down to the share `keep` (kimi.ts, context). */
function partPrompt(book: Book, n: number, keep: number): Msg[] {
  const part = book.parts[n - 1];
  const quotes = book.segs.filter((g) => inPart(part, [g.s, g.b])).map((g) => `${g.s}:${g.b}.${g.n}`);
  const prev = n > 1 && existsSync(marksFile(book, n - 1)) ? forModel(book, readFileSync(marksFile(book, n - 1), 'utf8').trim()) : '';
  const user = [
    context(book, n, keep),
    `# The cast so far (id | voice | name | role)\n\n${castText(book)}`,
    prev ? `# Marks of part ${n - 1} (done already)\n\n${prev}` : '',
    `# Mark part ${n}\n\nPart ${n} is paragraphs ${posText(part.from)} to ${posText(part.to)}. Here it is again:\n\n${text(book, n)}`,
    quotesAsked(quotes),
  ].filter(Boolean).join('\n\n');
  return [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }];
}

function linesIn(book: Book, n: number): string {
  const part = book.parts[n - 1];
  const spans = validate(book, false, [n]).marks.spans.filter((sp) => inPart(part, [sp.s, sp.b]));
  return `${spans.length} lines, ${spans.filter((s) => s.unsure).length} unsure`;
}

/** Who made part n's marks, saved as soon as they're written, so a stopped run picks up where it was. */
function stamp(book: Book, n: number, model: string, secs: number, fresh: boolean) {
  const l = ledger(book);
  const d = fresh ? undefined : l[n];
  writeJson(ledgerFile(book), { ...l, [n]: { model, rounds: (d?.rounds ?? 0) + 1, secs: Math.round((d?.secs ?? 0) + secs), at: new Date().toISOString() } });
}

/**
 * Marks parts all at once, a call each, then fixes the parts with errors (fixParts),
 * along with any in `alsoFix` (parts a stopped run left with errors). Returns the parts that
 * failed: no answer, or errors still. A failed part's marks file is left as it is, for the caller.
 */
export async function markParts(book: Book, ns: number[], lb: Balancer, alsoFix: number[] = []): Promise<number[]> {
  const answered: number[] = [];
  const answers = await Promise.allSettled(ns.map(async (n) => {
    const { reply, rung } = await lb.chat((keep) => partPrompt(book, n, keep), { book: book.key, part: n, round: 1 }, garbled);
    const { marks, cast } = split(reply.text);
    const clean = mendPart(book, n, marks);
    writeText(marksFile(book, n), clean);
    const merged = mergeCast(book, cast, rung.name);
    if (merged.same.size) writeText(marksFile(book, n), renameIds(clean, merged.same));
    stamp(book, n, rung.name, reply.secs, true);
    answered.push(n);
    console.log(`  part ${n}: ${rung.name}, ${mins(reply.secs)} (${mins(reply.firstS)} before the first token), ${count(reply.promptTokens)} tokens in, ${count(reply.outTokens)} out; ${linesIn(book, n)}, ${merged.added} new in the cast${merged.notes.length ? ` (${merged.notes.join('; ')})` : ''}, ${errorsFor(book, n).length} errors`);
  }));
  answers.forEach((a, i) => {
    if (a.status === 'rejected') console.log(`  part ${ns[i]}: no answer (${a.reason instanceof Error ? a.reason.message : String(a.reason)})`);
  });
  // Stopped, the answers missing aren't failures: what's here waits as it is for the next start.
  stopIfStopped();
  const all = [...new Set([...alsoFix, ...answered])].sort((a, b) => a - b);
  await fixParts(book, all, lb);
  return [...ns, ...alsoFix].filter((n) => !all.includes(n) || errorsFor(book, n).length);
}

/** How many parts a fix call takes, neighbours together, so a call cut to fit has the book around all of them. */
const FIXED_AT_ONCE = 8;

/** How often the parts with errors are fixed, at most. What's left after that is closed in code (closePart). */
const FIX_ROUNDS = 5;

/** How much of a paragraph a fix call says beside what's wrong in it: the call has the book too. */
const PARAGRAPH_SAID = 600;

/** The parts in fix calls. */
export function fixBatches(ns: number[]): number[][] {
  const calls: number[][] = [];
  for (let i = 0; i < ns.length; i += FIXED_AT_ONCE) calls.push(ns.slice(i, i + FIXED_AT_ONCE));
  return calls;
}

/**
 * Fix calls for every part check found errors in, all at once, then others for whatever is left,
 * for as long as each round leaves less wrong. A part with no answer, or that stays wrong, is
 * closed in code, so a model's slips never keep a book from its readers.
 */
async function fixParts(book: Book, ns: number[], lb: Balancer) {
  for (let round = 2; round < 2 + FIX_ROUNDS; round++) {
    const bad = withErrors(book, ns);
    if (!bad.length) return;
    stageOf.set(book.key, `Fixing what the check found (round ${round - 1})`);
    const wrong = () => bad.reduce((sum, n) => sum + wrongIn(book, n), 0);
    const was = wrong();
    const calls = fixBatches(bad);
    const answers = await Promise.allSettled(calls.map((some) => fixSome(book, some, round, lb)));
    answers.forEach((a, i) => {
      if (a.status === 'rejected') console.log(`  fix, round ${round}, parts ${calls[i].join(', ')}: no answer (${a.reason instanceof Error ? a.reason.message : String(a.reason)})`);
    });
    // A stop must not close parts in code: that's for what the models couldn't put right.
    stopIfStopped();
    console.log(`  fix, round ${round}: ${was} things wrong before it, ${wrong()} after`);
    if (wrong() >= was) break;
  }
  for (const n of withErrors(book, ns)) closePart(book, n);
}

/** A paragraph's words for a fix call, after its number. */
function said(book: Book, at: string): string {
  const [s, b] = at.split(':').map((n) => parseInt(n, 10));
  const words = onOneLine(blockAt(book, [s, b])?.text ?? '');
  return `[${s}:${b}] ${words.slice(0, PARAGRAPH_SAID)}`;
}

/** A numbered quote's own words for a fix call, then its paragraph, which may have more than one. */
function quoteSaid(book: Book, id: string): string {
  const g = book.segs.find((seg) => `${seg.s}:${seg.b}.${seg.n}` === id)!;
  const words = onOneLine((blockAt(book, [g.s, g.b])?.text ?? '').slice(g.start, g.end));
  return `${id} is ${words.slice(0, PARAGRAPH_SAID)}\n  in ${said(book, id)}`;
}

/** What a fix call is asked about part n: the lines it can't use, the speakers not in the cast, the quotes with no mark. */
function fixAsk(book: Book, n: number): string {
  const lines = readFileSync(marksFile(book, n), 'utf8').split(/\r?\n/);
  const bad = badLines(book, n);
  const good = lines.filter((line, i) => line.trim() && !bad.has(i + 1));
  const out = [`## Part ${n}\n\nIts marks so far:\n${good.join('\n')}`];
  if (bad.size) {
    const each = [...bad].map(([line, why]) => {
      const words = lines[line - 1].trim();
      const at = words.match(/^\d+:\d+/);
      return `${words}\n  ${why}${at ? `\n  ${said(book, at[0])}` : ''}`;
    });
    out.push(`Lines taken out, since they can't be used. Write each one right if the paragraph has speech with no line of its own, and leave it out if it doesn't:\n${each.join('\n')}`);
  }
  const unknown = strangers(book, n);
  if (unknown.size) {
    const each = [...unknown].map(([id, at]) => `${id}: ${at.map((line) => lines[line - 1].trim()).join('; ')}`);
    out.push(`Speakers who aren't in the cast. Add a cast line for each, or mark the lines again with the id the cast has:\n${each.join('\n')}`);
  }
  const { missing } = readMarks(book, [n]);
  if (missing.length) {
    out.push(`Quotes with no mark. Each needs a line:\n${missing.map((id) => quoteSaid(book, id)).join('\n')}`);
  }
  return out.join('\n\n');
}

/**
 * One fix call: it answers with only the lines that are missing or wrong, which go into the marks
 * each part has. Whole files came back longer than an answer may be, and with new slips in them.
 */
async function fixSome(book: Book, bad: number[], round: number, lb: Balancer) {
  const asked = bad.map((n) => fixAsk(book, n)).join('\n\n');
  const user = (keep: number) => [
    context(book, bad, keep),
    `# The cast so far (id | voice | name | role)\n\n${castText(book)}`,
    `# Fix these\n\ncheck found things wrong in the marks of ${bad.length === 1 ? 'this part' : `these ${bad.length} parts`}. Answer with only the lines that are missing or have to change, never the lines that are right already. Start each part's lines with a line like:\n=== part ${bad[0]} ===\nSpeech the tool didn't number is marked by its exact words, or with "12:7 whole elena" when the whole paragraph is one line of speech. Then the cast lines for anyone new.\n\n${asked}`,
  ].join('\n\n');
  const { reply, rung } = await lb.chat((keep) => [{ role: 'system', content: SYSTEM }, { role: 'user', content: user(keep) }], { book: book.key, fix: bad.join(','), round }, garbled);
  const byPart = new Map<number, string[]>();
  const castLines: string[] = [];
  let at: number | null = bad.length === 1 ? bad[0] : null;
  for (const raw of reply.text.split(/\r?\n/)) {
    const t = raw.trim();
    const h = t.match(/^=+\s*part\s+(\d+)\s*=+$/i);
    if (h) at = Number(h[1]);
    else if (isCastLine(t)) castLines.push(t);
    else if (at !== null) byPart.set(at, [...(byPart.get(at) ?? []), raw]);
  }
  const before = new Map(bad.map((n) => [n, wrongIn(book, n)]));
  const merged = mergeCast(book, castLines, rung.name);
  for (const [n, body] of byPart) {
    if (!bad.includes(n)) continue;
    const file = marksFile(book, n);
    const old = readFileSync(file, 'utf8');
    takeOut(book, n);
    const fix = renameIds(split(body.join('\n')).marks, merged.same);
    writeText(file, withFixes(book, n, renameIds(readFileSync(file, 'utf8'), merged.same), fix));
    takeOut(book, n);
    if (wrongIn(book, n) < before.get(n)!) {
      stamp(book, n, rung.name, reply.secs, false);
    } else {
      writeText(file, old);
    }
  }
  console.log(`  fix, round ${round}: ${rung.name}, ${mins(reply.secs)}, parts ${bad.join(', ')}; wrong still: ${bad.map((n) => `part ${n} ${wrongIn(book, n)}`).join(', ')}`);
}

/** A person's name from an id no one gave a cast line: "half-orc-scout" is "Half Orc Scout". */
function nameFrom(id: string): string {
  return id.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/**
 * What the fix calls left wrong in part n, put right with nothing made up: a line that can't be
 * used goes, so the narrator reads it; a quote no one was found for is an unknown voice, asked
 * about again with the unsure lines (settle); and a speaker with no cast line gets one, in the
 * narrator's voice.
 */
function closePart(book: Book, n: number) {
  const gone = takeOut(book, n);
  const { missing } = readMarks(book, [n]);
  if (missing.length) {
    const file = marksFile(book, n);
    const fix = missing.map((id) => `${id} unknown ?`).join('\n');
    writeText(file, withFixes(book, n, readFileSync(file, 'utf8'), fix));
  }
  const unknown = [...strangers(book, n).keys()];
  const merged = mergeCast(book, unknown.map((id) => `cast ${id} N minor | ${nameFrom(id)} | | Only in the marks of part ${n}`), 'check');
  if (merged.same.size) {
    const file = marksFile(book, n);
    writeText(file, renameIds(readFileSync(file, 'utf8'), merged.same));
  }
  console.log(`  part ${n}, closed in code: ${gone} lines taken out, ${missing.length} quotes unknown, ${unknown.length} speakers added`);
}

/** A line to settle: where it is in its marks file, the part it's in, and why it's asked about. */
export interface Unsure {
  file: string;
  n: number;
  part: number;
  note: string;
  line: string;
}

/**
 * Every line marked "?", and every line whose speech tag names someone else (tags.ts), read again
 * against the whole book in one call. A book too long for the model is read in batches: each
 * call has the parts that hold its lines, and the parts nearest them, as many as fit, and the
 * lines in parts it couldn't take go in the next call.
 */
export async function settle(book: Book, lb: Balancer) {
  const c = validate(book, false);
  const why = new Map<string, string>();
  for (const sp of c.marks.spans) {
    if (sp.unsure) why.set(sp.where, '');
  }
  for (const t of c.tagged) {
    if (!why.has(t.span.where)) why.set(t.span.where, `its speech tag names ${t.names.join(' or ')}`);
  }
  if (!why.size) return console.log('  No unsure lines.');
  let left: Unsure[] = [...why].map(([where, note]) => {
    const [file, n] = where.split(':');
    const path = join(bookDir(book.key), file);
    const line = readFileSync(path, 'utf8').split(/\r?\n/)[Number(n) - 1].trim();
    return { file: path, n: Number(n), part: Number(basename(file, '.txt')), note, line };
  });
  while (left.length) {
    const asked = await settleSome(book, lb, left);
    left = left.filter((x) => !asked.includes(x));
    if (left.length) console.log(`  ${left.length} unsure lines left for the next call, in parts it couldn't take.`);
  }
}

/**
 * What a settle call with `keep`'s share of the book takes: the parts that hold the lines first,
 * then the parts nearest them, and the lines in the parts it takes.
 */
export function settleCall(book: Book, all: Unsure[], keep: number): { parts: number[]; items: Unsure[] } {
  const holding = [...new Set(all.map((x) => x.part))].sort((a, b) => a - b);
  const parts = keptParts(book, holding, keep);
  const items = all.filter((x) => parts.includes(x.part));
  return { parts, items };
}

/**
 * A settle answer that leaves out which words it's about ("marlo ?", or "12:7 marlo ?" for a line
 * made from its words), with the line's own quote number or words put before it.
 */
export function withQuote(line: string, answer: string): string {
  const about = line.match(/^\d+:\d+(?:\.\d+|(?:@\d+)? ".*") /);
  const speaker = answer.replace(/^\d+:\d+ /, '');
  if (!about || !/^\S+(?: think)?(?: \?)?$/.test(speaker)) return answer;
  // Only a numbered quote can be "-", not speech.
  if (speaker === '-' && about[0].includes('"')) return answer;
  return about[0] + speaker;
}

/** One settle call: the lines in the parts it could take, which it returns. */
async function settleSome(book: Book, lb: Balancer, all: Unsure[]): Promise<Unsure[]> {
  const holding = [...new Set(all.map((x) => x.part))];
  // The lines of the try that was answered: each try is cut to fit its model.
  let items: Unsure[] = [];
  const user = (keep: number) => {
    items = settleCall(book, all, keep).items;
    const listed = items.map((x, i) => {
      if (x.note) return `U${i + 1} ${x.line}    (${x.note})`;
      return `U${i + 1} ${x.line}`;
    });
    return [
      context(book, holding, keep),
      `# The cast (id | voice | name | role)\n\n${castText(book)}`,
      `# Settle these\n\nThese ${items.length} marks are unsure, or their speech tag names someone else (said in brackets after them). Read each one's paragraph again, with everything the book says around it, and decide. A tag names who speaks unless it's about someone else. Answer with one line per item, its number and then the mark, fixed or kept, with ? only if two readings still fit:\nU1 12:2.1 marlo\nAnswer with those lines only, plus cast lines for anyone new.\n\n${listed.join('\n')}`,
    ].join('\n\n');
  };
  const { reply, rung } = await lb.chat((keep) => [{ role: 'system', content: SYSTEM }, { role: 'user', content: user(keep) }], { book: book.key, settle: all.length });
  // The last answer, to see why lines stayed unsure. Marks and cast lines only, never the book's text.
  writeText(join(bookDir(book.key), 'settle-answer.txt'), reply.text);
  const files = [...new Set(items.map((x) => x.file))];
  const before = new Map(files.map((f) => [f, readFileSync(f, 'utf8')]));
  const lines = new Map(files.map((f) => [f, before.get(f)!.split(/\r?\n/)]));
  const castLines: string[] = [];
  let changed = 0;
  let settled = 0;
  for (const raw of reply.text.split(/\r?\n/)) {
    const t = raw.trim();
    if (isCastLine(t)) { castLines.push(t); continue; }
    const m = t.match(/^U(\d+)[:.]?\s+(.+)$/);
    const item = m && items[Number(m[1]) - 1];
    if (!item) continue;
    // The note in brackets, if the answer copied it, isn't part of the mark.
    const answer = m[2].replace(/\s+\([^()]*\)\s*$/, '');
    const mark = mend(book, item.part, withQuote(item.line, answer));
    // The answer has to be about the same quote, or the same paragraph for one added by its words.
    const same = (a: string) => a.match(/^(\d+:\d+(?:\.\d+)?)/)?.[1];
    if (same(mark) !== same(item.line)) continue;
    if (mark !== item.line) changed++;
    if (!/\s\?(\s|$)|\?$/.test(mark)) settled++;
    lines.get(item.file)![item.n - 1] = mark;
  }
  const cast = join(bookDir(book.key), 'cast.json');
  const castBefore = readFileSync(cast, 'utf8');
  const merged = mergeCast(book, castLines, rung.name);
  const settledText = (f: string) => renameIds(lines.get(f)!.join('\n'), merged.same);
  for (const f of files) writeText(f, settledText(f));
  let errors = validate(book, false).errors;
  // A file the answer broke goes back to what it was, and the rest of the answer stays.
  const broken = files.filter((f) => errors.some((e) => e.includes(`marks/${basename(f)}`)));
  for (const f of broken) writeText(f, before.get(f)!);
  if (broken.length) {
    console.log(`  ${rung.name}'s answer made errors in ${broken.length} of ${files.length} parts, so those were left as they were. The first: ${errors[0]}`);
    errors = validate(book, false).errors;
  }
  if (errors.length) {
    for (const f of files) writeText(f, before.get(f)!);
    writeText(cast, castBefore);
    console.log(`  ${rung.name}'s answer made ${errors.length} errors, so it was left out. The first: ${errors[0]}`);
    return items;
  }
  console.log(`  ${rung.name} settled ${settled} of ${items.length} unsure or tagged lines, ${changed} of them changed, in ${mins(reply.secs)}.`);
  return items;
}

/**
 * After settling, nothing more can be asked: every line still unsure keeps its best guess for good,
 * "unknown" or a name, and the count goes in the log. Freaks, one line in all and unsure after every
 * settle, was 100% unsure and failed check --final on every try.
 */
export function acceptGuesses(book: Book): number {
  let kept = 0;
  for (const { n } of book.parts) {
    const file = marksFile(book, n);
    if (!existsSync(file)) continue;
    const marks = readFileSync(file, 'utf8');
    const accepted = marks.split('\n').map((line) => {
      const sure = withoutDoubt(line.trim());
      if (sure === line.trim()) return line;
      kept++;
      return sure;
    }).join('\n');
    if (accepted !== marks) writeText(file, accepted);
  }
  return kept;
}

/**
 * Settles a marked book's unsure lines, twice, and what's left keeps its best guess. The golden set
 * marks its passages through here too (evals/speakers).
 */
export async function settleTwice(book: Book, lb: Balancer) {
  stageOf.set(book.key, 'Settling unsure lines (1 of 2)');
  await settle(book, lb);
  // Now and then a settle answer decides almost none of them, and the same question again decides
  // nearly all (Mushoku Vol. 12: 0 of 18, then 17 of 18). So whatever is left gets a second go.
  stageOf.set(book.key, 'Settling unsure lines (2 of 2)');
  await settle(book, lb);
  const kept = acceptGuesses(book);
  if (kept) console.log(`${book.title}: ${kept} lines still unsure after settling keep their best guess.`);
}

/**
 * Marks every part of a book not marked yet, remarks the parts a fallback model made, settles the
 * unsure lines, gives everyone their voices (casting.ts) and packs it. flags: to (stop after part n), settle (only settle), no-pack.
 */
export async function markBook(key: string, lb: Balancer, top: Balancer, flags: Record<string, string | true>) {
  const book = loadBook(key);
  const tag = book.title;
  stageOf.set(key, 'Checking the marks');
  // Parts a stopped run left with errors go straight to the fix. A part that failed for good last
  // time leaves a gap, which check calls skipped: both are fine here.
  const marked = Object.keys(ledger(book)).map(Number);
  for (const n of withErrors(book, marked)) {
    writeText(marksFile(book, n), mendPart(book, n, readFileSync(marksFile(book, n), 'utf8')));
  }
  const broken = withErrors(book, marked);
  const mine = new Set(broken.map((n) => `marks/${partName(n)}.txt`));
  const start = validate(book, false).errors.filter((e) => !e.startsWith('parts skipped') && ![...mine].some((m) => e.includes(m)));
  if (start.length) throw new Error(`${tag}: check has ${start.length} errors before marking; fix them first. The first: ${start[0]}`);

  if (!flags.settle) {
    const to = typeof flags.to === 'string' ? Number(flags.to) : Infinity;
    const todo = validate(book, false).todo.filter((n) => n <= to);
    if (todo.length || broken.length) {
      if (broken.length) console.log(`${tag}: parts ${broken.join(', ')} have errors from last time, and get fixed with the rest`);
      if (todo.length) console.log(`${tag}: marking parts ${todo.join(', ')}, all at once`);
      const failed = await markParts(book, todo, lb, broken);
      if (failed.length) {
        const dir = join(bookDir(book.key), 'failed');
        mkdirSync(dir, { recursive: true });
        for (const n of failed) if (existsSync(marksFile(book, n))) renameSync(marksFile(book, n), join(dir, `${partName(n)}.txt`));
        throw new Error(`${tag}: parts ${failed.join(', ')} failed (their last answers are in failed/). Run mark again to retry just those.`);
      }
    }
    if (validate(book, false).todo.length) return console.log(`${tag}: stopped after part ${to}.`);

    // Parts a fallback model made, marked again by a primary one. Some parts they keep answering empty
    // (a scene they won't touch), so after a few tries those keep the fallback's marks and the book packs.
    // A model taken off the ladder since (DeepSeek, in Vol. 9 of Mushoku) was a primary then: its parts stay.
    const fallbacks = LADDER.filter((r) => !r.primary).map((r) => r.name);
    const redo = Object.entries(ledger(book)).filter(([, d]) => fallbacks.includes(d.model)).map(([n]) => Number(n));
    const who = PRIMARY.map((r) => r.name).join(' or ');
    if (redo.length) {
      console.log(`${tag}: parts ${redo.join(', ')} again, with ${who}`);
      stageOf.set(key, `Marking again the ${redo.length} parts the backup model did`);
      const old = new Map(redo.map((n) => [n, readFileSync(marksFile(book, n), 'utf8')]));
      const oldLedger = ledger(book);
      const failed = await markParts(book, redo, top);
      for (const n of failed) writeText(marksFile(book, n), old.get(n)!);
      if (failed.length) {
        writeJson(ledgerFile(book), { ...ledger(book), ...Object.fromEntries(failed.map((n) => [n, oldLedger[n]])) });
        console.log(`${tag}: ${who} couldn't redo parts ${failed.join(', ')}, so they keep the fallback's marks.`);
      }
    }
  }

  console.log(`${tag}: settling unsure lines`);
  await settleTwice(book, lb);
  stageOf.set(key, 'Casting the voices');
  const told = loadQueue().books.find((b) => b.key === key)?.lang;
  await castVoices(book, lb, castLang(told));
  if (flags['no-pack']) return;
  stageOf.set(key, 'Saving');
  // Revisit notes come from notes, for the whole book. Other notes that stop partway would show a
  // Revisit that knows only the start, so they wait in notes.partial.json and the book packs without any.
  const notes = join(bookDir(book.key), 'notes.json');
  const partial = validate(book, false).notes;
  if (Object.keys(ledger(book)).length && !notesDone(book) && partial && partial.people.length + partial.places.length + partial.terms.length) {
    renameSync(notes, join(bookDir(book.key), 'notes.partial.json'));
    console.log(`${tag}: its Revisit notes stop partway, so they're kept in notes.partial.json and left out of the pack.`);
  }
  if (!existsSync(notes)) writeJson(notes, { people: [], places: [], terms: [] });
  const final = validate(book, true);
  if (final.errors.length) throw new Error(`${tag}: check --final has ${final.errors.length} errors; not packing. The first: ${final.errors[0]}`);
  packBook(book, packBy(book));
}
