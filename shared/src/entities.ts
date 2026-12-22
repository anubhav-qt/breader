/** The HTML codes sites leave in names and descriptions, beyond the numbered ones. */
const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: '’', nbsp: ' ', shy: '',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', laquo: '«', raquo: '»',
  ndash: '–', mdash: '\u2014', hellip: '…', middot: '·', bull: '•', deg: '°', times: '×',
  copy: '©', reg: '®', trade: '™', hearts: '♥', star: '☆',
};
const CODE = /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi;

/** The letter a number stands for, or null for one that's no letter. An apostrophe is the curly one, as elsewhere. */
function letterOf(n: number): string | null {
  if (n === 39) return '’';
  if (n < 32 && n !== 9 && n !== 10) return null;
  if (n >= 0xd800 && n <= 0xdfff) return null;
  if (n > 0x10ffff) return null;
  return String.fromCodePoint(n);
}

/** Text with its HTML codes (`&#8217;`, `&amp;`) as the letters they stand for, once; one unknown stays as it is. */
export function decoded(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(CODE, (code, decimal?: string, hex?: string, name?: string) => {
    let letter: string | null | undefined;
    if (decimal) letter = letterOf(parseInt(decimal, 10));
    else if (hex) letter = letterOf(parseInt(hex, 16));
    else if (name) letter = NAMED[name.toLowerCase()];
    return letter ?? code;
  });
}
