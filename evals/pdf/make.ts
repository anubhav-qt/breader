import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

/*
 * Makes the golden set's PDFs (files/, committed). Each page in sources/ is printed by the
 * installed Chrome. The few things Chrome can't make (a scan, a font that hides its letters or isn't
 * in the file, a turned page) are written below as raw PDF objects.
 *
 *   ai/node_modules/.bin/tsx evals/pdf/make.ts                  every file
 *   ai/node_modules/.bin/tsx evals/pdf/make.ts --only poem      one file
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SOURCES = join(HERE, 'sources');
const FILES = join(HERE, 'files');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
/** Chrome is ended if it hasn't printed by then. */
const LONGEST_MS = 30_000;

/* Printed by Chrome */

/** A source may ask Chrome for more: <meta name="chrome-flag" content="--...">. */
const FLAG = /<meta name="chrome-flag" content="([^"]+)">/;

async function flagsFor(source: string): Promise<string[]> {
  const found = FLAG.exec(await readFile(source, 'utf8'));
  if (found) return [found[1]];
  // Tags for screen readers double a file's size, and nothing here reads them.
  return ['--disable-pdf-tagging'];
}

/** Runs one Chrome of our own to the end, or ends it: it and its helpers are one process group. */
function runChrome(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const chrome = spawn(CHROME, args, { detached: true, stdio: 'ignore' });
    const end = () => {
      try {
        process.kill(-chrome.pid!, 'SIGKILL');
      } catch {
        // It has ended already.
      }
    };
    const late = setTimeout(end, LONGEST_MS);
    chrome.on('error', reject);
    chrome.on('exit', () => {
      clearTimeout(late);
      end();
      resolve();
    });
  });
}

async function print(id: string) {
  const source = join(SOURCES, `${id}.html`);
  const out = join(FILES, `${id}.pdf`);
  const profile = await mkdtemp(join(tmpdir(), 'pdf-eval-chrome-'));
  await rm(out, { force: true });
  try {
    await runChrome([
      '--headless=new',
      `--user-data-dir=${profile}`,
      '--no-pdf-header-footer',
      ...(await flagsFor(source)),
      `--print-to-pdf=${out}`,
      pathToFileURL(source).href,
    ]);
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  }
  await stat(out);
}

/* Written by hand */

/** A page's size in points, its drawing steps, and how the file says to turn it. */
interface Sheet {
  width: number;
  height: number;
  steps: string;
  turn?: number;
}

/** A PDF of these pages. `shared` are the objects they all use, numbered from 3, and `resources` names them. */
function pdfOf(sheets: Sheet[], shared: Buffer[], resources: string): Buffer {
  const first = 3 + shared.length;
  const kids = sheets.map((_, i) => `${first + i * 2} 0 R`).join(' ');
  const objects: Buffer[] = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from(`<< /Type /Pages /Kids [${kids}] /Count ${sheets.length} >>`),
    ...shared,
  ];
  sheets.forEach((sheet, i) => {
    const turn = sheet.turn ? ` /Rotate ${sheet.turn}` : '';
    const box = `/MediaBox [0 0 ${sheet.width} ${sheet.height}]${turn}`;
    objects.push(Buffer.from(`<< /Type /Page /Parent 2 0 R ${box} /Resources ${resources} /Contents ${first + i * 2 + 1} 0 R >>`));
    objects.push(stream('', Buffer.from(sheet.steps, 'latin1')));
  });

  const parts: Buffer[] = [Buffer.from('%PDF-1.7\n')];
  const places: number[] = [];
  let at = parts[0].length;
  objects.forEach((object, i) => {
    const whole = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), object, Buffer.from('\nendobj\n')]);
    places.push(at);
    parts.push(whole);
    at += whole.length;
  });
  const rows = places.map((place) => `${String(place).padStart(10, '0')} 00000 n \n`).join('');
  const table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${rows}`;
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`;
  parts.push(Buffer.from(table + trailer));
  return Buffer.concat(parts);
}

function stream(entries: string, data: Buffer): Buffer {
  const head = Buffer.from(`<< ${entries} /Length ${data.length} >>\nstream\n`);
  return Buffer.concat([head, data, Buffer.from('\nendstream')]);
}

const HELVETICA = Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');

/** Helvetica's letter widths, in thousandths of the size: only those the hand-written pages use. */
const WIDTHS: Record<string, number> = {
  ' ': 278, ',': 278, '.': 278, '-': 333,
  A: 667, H: 722, I: 278, M: 833, O: 778, T: 611, W: 944,
  a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222, k: 500, l: 222, m: 833,
  n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278, u: 556, v: 500, w: 722, x: 500, y: 500, z: 500,
};

const SIZE = 11;
const LEADING = 15;
const INDENT = 18;
const LEFT = 40;
const WIDTH = 280;

function widthOf(text: string): number {
  let total = 0;
  for (const letter of text) {
    if (WIDTHS[letter] === undefined) throw new Error(`No width for "${letter}"`);
    total += WIDTHS[letter];
  }
  return (total * SIZE) / 1000;
}

/** A line to draw: its words, where from the page's left and top, and the extra room at each space. */
interface SetLine {
  text: string;
  x: number;
  top: number;
  spacing: number;
}

/** A paragraph's words cut into lines that fit, the first one set in. */
function wrapped(paragraph: string): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of paragraph.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    const room = lines.length ? WIDTH : WIDTH - INDENT;
    if (line && widthOf(next) > room) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  lines.push(line);
  return lines;
}

/** Paragraphs already cut into lines, set one under the other and justified, but for each one's last line. */
function typeset(paragraphs: string[][], top: number): SetLine[] {
  const out: SetLine[] = [];
  let y = top;
  for (const lines of paragraphs) {
    lines.forEach((text, i) => {
      const indent = i === 0 ? INDENT : 0;
      const spaces = text.split(' ').length - 1;
      let spacing = 0;
      if (i < lines.length - 1 && spaces) spacing = (WIDTH - indent - widthOf(text)) / spaces;
      out.push({ text, x: LEFT + indent, top: y, spacing });
      y += LEADING;
    });
  }
  return out;
}

const escaped = (text: string) => text.replace(/[\\()]/g, '\\$&');

/** The steps that draw a line on an upright page. */
function drawn(line: SetLine, height: number): string {
  const y = height - line.top;
  return `BT /F1 ${SIZE} Tf ${line.spacing.toFixed(3)} Tw 1 0 0 1 ${line.x} ${y} Tm (${escaped(line.text)}) Tj ET\n`;
}

/** The steps that draw a line on a page the file turns a quarter clockwise, so it shows upright. */
function drawnSideways(line: SetLine): string {
  return `BT /F1 ${SIZE} Tf ${line.spacing.toFixed(3)} Tw 0 1 -1 0 ${line.top} ${line.x} Tm (${escaped(line.text)}) Tj ET\n`;
}

const PAGE = { width: 360, height: 504 };

/** Words cut at line ends, drawn in an order no one would read them in. */
function drawingOrder(): Buffer {
  const lines = typeset([
    [
      'The keeper of the western light was a metho-',
      'dical person who wrote up the journal every eve-',
      'ning, whatever the weather had done to him du-',
      'ring the day.',
    ],
    [
      'His successor preferred conversation, and the jour-',
      'nal for the following winter is remarkably short.',
    ],
  ], 60);
  const order = [3, 1, 5, 0, 4, 2];
  const steps = order.map((i) => drawn(lines[i], PAGE.height)).join('');
  return pdfOf([{ ...PAGE, steps }], [HELVETICA], '<< /Font << /F1 3 0 R >> >>');
}

/** A grey picture of paper, for a scan's page. */
function paper(): Buffer {
  const width = 36;
  const height = 50;
  const dots = Buffer.alloc(width * height);
  for (let i = 0; i < dots.length; i++) dots[i] = 225 + ((i * 7) % 20);
  const entries = `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`;
  return stream(entries, deflateSync(dots));
}

const SCANNED = [
  [
    'The minutes of the last meeting were read and approved, after a correction touching the price of rope which the treasurer had set down wrongly.',
    'Mr Ashby reported that the winter moorings were sound, with the exception of the third from the steps, where the chain has worn thin and ought to be changed before the autumn.',
    'It was agreed to ask two smiths for their prices and to take the lower, provided that the work could be done within the month.',
  ],
  [
    'The secretary then laid before the committee a letter from the owner of the boathouse, who complains that members leave their oars across his door.',
    'After some discussion, which was warmer than the matter deserved, it was resolved that a rack should be put up against the south wall.',
    'There being no other business, the meeting closed a little before ten, and the next was fixed for the first Monday of the following month.',
  ],
];

/** Each page is one picture, with the words a program read off it drawn unseen on top (3 Tr). */
function scan(): Buffer {
  const sheets = SCANNED.map((paragraphs) => {
    const picture = `q ${PAGE.width} 0 0 ${PAGE.height} 0 0 cm /Im1 Do Q\n`;
    const words = typeset(paragraphs.map(wrapped), 60).map((line) => drawn(line, PAGE.height)).join('');
    return { ...PAGE, steps: `${picture}q 3 Tr\n${words}Q\n` };
  });
  return pdfOf(sheets, [HELVETICA, paper()], '<< /Font << /F1 3 0 R >> /XObject << /Im1 4 0 R >> >>');
}

const LETTER = ['Acme Supply Company', '4 May 1998', 'Dear Mrs. Bennet,', 'Your order was sent on Monday.', 'Total due: 45 dollars.', 'Yours sincerely,', 'John Smith', '3TJ?VJ'];

/** A scanned page of a few short parts, each said once, and a stain read as letters. */
function scannedLetter(): Buffer {
  const picture = `q ${PAGE.width} 0 0 ${PAGE.height} 0 0 cm /Im1 Do Q\n`;
  const words = LETTER.map((text, i) => drawn({ text, x: LEFT, top: 60 + i * 40, spacing: 0 }, PAGE.height)).join('');
  return pdfOf([{ ...PAGE, steps: `${picture}q 3 Tr\n${words}Q\n` }], [HELVETICA, paper()], '<< /Font << /F1 3 0 R >> /XObject << /Im1 4 0 R >> >>');
}

const BOAT = '0.6 g 60 150 240 40 re f 0 g 175 190 6 200 re f 190 200 m 190 380 l 290 200 l h f\n';
const SEA = '0.3 g 40 100 280 20 re f 40 60 280 12 re f\n';

function noWords(): Buffer {
  return pdfOf([{ ...PAGE, steps: BOAT + SEA }, { ...PAGE, steps: SEA + BOAT }], [], '<< >>');
}

/** A drawing on every page, and one line said about it. */
function pictureBook(): Buffer {
  const said = ['Tom had a small red boat.', 'As soon as it was light he rowed it to the island.', 'The gulls came along to look for crumbs.', 'At night the boat slept beside the wall.'];
  const sheets = said.map((line) => {
    const words = typeset([wrapped(line)], 60).map((set) => drawn(set, PAGE.height)).join('');
    return { ...PAGE, steps: `${BOAT}${SEA}0 g\n${words}` };
  });
  return pdfOf(sheets, [HELVETICA], '<< /Font << /F1 3 0 R >> >>');
}

/** Pages of pictures no program read the words off, each stamped by the library that gave them out. */
function stampedScan(): Buffer {
  const picture = `q ${PAGE.width} 0 0 ${PAGE.height} 0 0 cm /Im1 Do Q\n`;
  const stamp = typeset([['Given out by the Harbour Library, 3 May']], PAGE.height - 24).map((line) => drawn(line, PAGE.height)).join('');
  const sheet = { ...PAGE, steps: picture + stamp };
  return pdfOf([sheet, sheet, sheet, sheet], [HELVETICA, paper()], '<< /Font << /F1 3 0 R >> /XObject << /Im1 4 0 R >> >>');
}

/** Codes a font may give any letter to: none of them means anything by itself. */
const CODES = [1, 2, 3, 4, 5, 6, 7, 8, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31];
const HIDDEN = 'the pilot book gives the depth over the bar at low water and warns that the sand moves after every gale so that '
  + 'no figure printed here should be trusted without a cast of the lead and a second look at the marks on the hill '
  + 'which must be kept in line until the red buoy is well astern and the church tower opens past the end of the quay';

/** The same words in a font with its own codes and no table saying which letter each one is. */
function unknownFont(): Buffer {
  const names = CODES.map((code) => `${code} /x${code}`).join(' ');
  const procs = CODES.map((code, i) => `/x${code} ${4 + (i % 2)} 0 R`).join(' ');
  const font = Buffer.from(
    '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 600 700] /FontMatrix [0.001 0 0 0.001 0 0] '
    + `/Encoding << /Type /Encoding /Differences [${names} 32 /space] >> /CharProcs << ${procs} /space 6 0 R >> `
    + `/FirstChar 1 /LastChar 32 /Widths [${Array(32).fill(500).join(' ')}] /Resources << >> >>`,
  );
  const tall = stream('', Buffer.from('500 0 d0 60 0 360 700 re f'));
  const short = stream('', Buffer.from('500 0 d0 60 0 360 480 re f'));
  const blank = stream('', Buffer.from('500 0 d0'));

  const hex = (text: string) => [...text].map((letter) => {
    const code = letter === ' ' ? 32 : CODES[letter.charCodeAt(0) - 97];
    return code.toString(16).padStart(2, '0');
  }).join('');
  const lines: string[] = [];
  for (const word of HIDDEN.split(' ')) {
    const next = lines.length ? `${lines[lines.length - 1]} ${word}` : word;
    if (lines.length && next.length <= 48) lines[lines.length - 1] = next;
    else lines.push(word);
  }
  const steps = lines.map((line, i) => `BT /F1 ${SIZE} Tf 1 0 0 1 ${LEFT} ${PAGE.height - 60 - i * LEADING} Tm <${hex(line)}> Tj ET\n`).join('');
  return pdfOf([{ ...PAGE, steps }], [font, tall, short, blank], '<< /Font << /F1 3 0 R >> >>');
}

const LEAFLET = [
  'The first page of this leaflet was made in the ordinary way, upright, and it reads from the top to the bottom as any page does.',
  'The second page was stored on its side and carries an instruction to turn it, which every reader obeys without being asked.',
  'The third page is upright again, and the three together should read as one short leaflet.',
];

/** Three pages that all show upright; the second is stored on its side. */
function rotated(): Buffer {
  const sheets = LEAFLET.map((paragraph, i): Sheet => {
    const lines = typeset([wrapped(paragraph)], 60);
    if (i !== 1) return { ...PAGE, steps: lines.map((line) => drawn(line, PAGE.height)).join('') };
    return { width: PAGE.height, height: PAGE.width, turn: 90, steps: lines.map(drawnSideways).join('') };
  });
  return pdfOf(sheets, [HELVETICA], '<< /Font << /F1 3 0 R >> >>');
}

const CAT = ['吾輩は猫である。名前はまだ無い。どこで生れたかと', 'んと見当がつかぬ。何でも薄暗いじめじめした所で泣', 'いていた事だけは記憶している。'];
const LIGHT = ['등대지기는 저녁마다 등불을 켜고 바다를', '바라보았다. 작은 배 한 척이 항구로', '들어오고 있었다.'];

/** A page's words in a font whose codes are two bytes a letter. `under` is the font itself, `shared` what it needs. */
function twoBytes(steps: string, font: string, under: string, shared: Buffer[] = []): Buffer {
  const whole = Buffer.from(`<< /Type /Font /Subtype /Type0 /BaseFont /Named ${font} /DescendantFonts [<< /Type /Font /BaseFont /Named ${under} `
    + '/FontDescriptor << /Type /FontDescriptor /FontName /Named /Flags 4 /FontBBox [0 -120 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >> >>] >>');
  return pdfOf([{ ...PAGE, steps }], [whole, ...shared], '<< /Font << /F1 3 0 R >> >>');
}

const hexOf = (text: string) => Buffer.from(text, 'utf16le').swap16().toString('hex');
const placed = (x: number, line: number, show: string) => `BT /F1 ${SIZE} Tf 1 0 0 1 ${x.toFixed(2)} ${PAGE.height - 60 - line * LEADING} Tm ${show} ET\n`;

/** A page in a font the file only names, its letters numbered by a table the reader is meant to have (`map`). */
function namedLetters(lines: string[], map: string, order: string): Buffer {
  const steps = lines.map((line, i) => placed(LEFT, i, `<${hexOf(line)}> Tj`)).join('');
  return twoBytes(steps, `/Encoding /${map}`, `/Subtype /CIDFontType0 /CIDSystemInfo << /Registry (Adobe) /Ordering (${order}) /Supplement 2 >> /DW 1000 /W [1 [300]]`);
}

const HINDI = [
  'दीपघर का रखवाला हर शाम बत्ती जलाता था और समुद्र की शर्तों के',
  'अधीन रहता था। किसी ने उसे कंधे पर हाथ रखकर यह निर्धारित',
  'काम दिया था, इसलिए वह रविवार को भी बिना शिकायत के आता था।',
];

/** One syllable: an r over it, its consonants, its vowel sign and the dots over it. */
const SYLLABLE = /(र्(?=[क-ह]))?((?:[क-ह]़?्)*[क-ह]़?)([ा-ौ]*)([ँ-ः]*)/g;

/** Hindi in the order it's drawn, as a Mac's own PDFs have it: the short i before its letters, the r after them. */
const asDrawn = (text: string) => text.replace(SYLLABLE, (_, r = '', letters: string, vowel: string, dots: string) => {
  const early = vowel.includes('ि') ? 'ि' : '';
  return early + letters + vowel.replace('ि', '') + r + dots;
});

/** Letters a Hindi font draws over or under the one before: they take no room. */
const OVER = /[ँंु-ै़्]/;

/** Hindi as a Mac draws it: a dot over a letter is drawn back over it, and the pen then set where the next one goes. */
function hindiDrawn(): Buffer {
  let steps = '';
  HINDI.map(asDrawn).forEach((line, i) => {
    let x = LEFT;
    for (const letter of line) {
      const over = /[ँं]/.test(letter);
      steps += placed(over ? x - SIZE * 0.25 : x, i, `<${hexOf(letter)}> Tj`);
      if (letter === ' ') x += SIZE * 0.28;
      else if (!OVER.test(letter)) x += SIZE * 0.55;
    }
  });
  const names = stream('', Buffer.from('/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Named def /CMapType 2 def '
    + '1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfrange <0020> <007E> <0020> <0900> <097F> <0900> endbfrange endcmap end end'));
  const widths = '/W [32 32 280 2305 2306 0 2364 2364 0 2369 2376 0 2381 2381 0]';
  const under = `/Subtype /CIDFontType2 /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 550 ${widths}`;
  return twoBytes(steps, '/Encoding /Identity-H /ToUnicode 4 0 R', under, [names]);
}

/** A Korean book's lines are all as long, so they end inside a word as often as after one. */
const LONG_LINES = [
  '등대지기는 저녁마다 등불을 켜고 바다를 바라보았다.',
  '바다를 오래 바라보면 배가 들어오는 것을 누구보다 먼저 알 수 있었다.',
  '등대지기는 배가 들어오는 날이면 등불을 두 개 켜고 항구로 내려갔다.',
  '항구로 내려가는 길은 어두웠지만 등대지기는 등불을 들고 천천히 걸었다.',
  '어두웠지만 길은 늘 같았고, 등불을 든 사람은 길을 잃지 않았다.',
  '저녁마다 같은 길을 걷는 사람은 등대지기뿐이었다.',
  '배가 많은 날이면 천천히 걸었고, 배가 없는 날이면 바다를 오래 보는 것을 좋아했다.',
].join(' ');

function cutAnywhere(text: string, room: number): string[] {
  const lines: string[] = [];
  for (let rest = text; rest; rest = rest.slice(room).trimStart()) lines.push(rest.slice(0, room).trimEnd());
  return lines;
}

const BY_HAND: Record<string, () => Buffer> = {
  'drawing-order': drawingOrder,
  scan,
  'scanned-letter': scannedLetter,
  'no-words': noWords,
  'picture-book': pictureBook,
  'stamped-scan': stampedScan,
  'unknown-font': unknownFont,
  rotated,
  'japanese-named': () => namedLetters(CAT, 'UniJIS-UTF16-H', 'Japan1'),
  'korean-named': () => namedLetters(LIGHT, 'UniKS-UTF16-H', 'Korea1'),
  'korean-cut': () => namedLetters(cutAnywhere(LONG_LINES, 26), 'UniKS-UTF16-H', 'Korea1'),
  'hindi-drawn': hindiDrawn,
};

async function main() {
  const at = process.argv.indexOf('--only');
  const only = at < 0 ? null : process.argv[at + 1];
  const printed = (await readdir(SOURCES)).filter((name) => name.endsWith('.html')).map((name) => name.slice(0, -5));
  const ids = [...printed, ...Object.keys(BY_HAND)].filter((id) => !only || id === only).sort();
  if (ids.length === 0) throw new Error(`No file ${only}`);
  await mkdir(FILES, { recursive: true });
  for (const id of ids) {
    const out = join(FILES, `${id}.pdf`);
    const byHand = BY_HAND[id];
    if (byHand) await writeFile(out, byHand());
    else await print(id);
    const { size } = await stat(out);
    console.log(`${id.padEnd(22)} ${(size / 1024).toFixed(0).padStart(4)} KB`);
  }
}

main().catch((e: unknown) => {
  console.error(e);
  process.exitCode = 1;
});
