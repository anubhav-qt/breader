import { describe, expect, it } from 'vitest';
import type { ExtensionAdminRow, ExtensionState } from '@breader/shared/extensions';
import type { TrackerAskRow } from '@breader/shared/trackers';
import { ago } from './format';
import { askFactsOf, countOf, factsOf, isAskShow, shownAsks, shownRows, tickedOf } from './sourcesView';

/* The Sources part's lists, counts, ticks and one-line facts. */

function row(name: string, state: ExtensionState, more: Partial<ExtensionAdminRow> = {}): ExtensionAdminRow {
  const base: ExtensionAdminRow = {
    pkg: `eu.kanade.tachiyomi.extension.en.${name.toLowerCase()}`,
    name,
    lang: 'en',
    adult: false,
    state,
    trial: null,
    fails: 0,
    libraries: 0,
    installed: false,
    asks: [],
  };
  return { ...base, ...more };
}

const worth = [
  row('Webtoons', 'passed'),
  row('Kingdom', 'failed'),
  row('Katana', 'new'),
  row('Pill', 'approved'),
  row('Tcb', 'off'),
  row('Leviatan', 'refused'),
];
const store = [...worth, row('Extra', 'new'), row('More', 'new')];

describe('shownRows', () => {
  it('shows each list its own states', () => {
    expect(shownRows('pick', worth, null, '')?.map((r) => r.name)).toEqual(['Webtoons', 'Kingdom', 'Katana']);
    expect(shownRows('approved', worth, null, '')?.map((r) => r.name)).toEqual(['Pill']);
    expect(shownRows('off', worth, null, '')?.map((r) => r.name)).toEqual(['Tcb']);
    expect(shownRows('refused', worth, null, '')?.map((r) => r.name)).toEqual(['Leviatan']);
  });

  it('shows the whole store only once it came', () => {
    expect(shownRows('store', worth, null, '')).toBeNull();
    expect(shownRows('store', worth, store, '')).toHaveLength(8);
  });

  it('has nothing while the list is still coming', () => {
    expect(shownRows('pick', null, null, '')).toBeNull();
  });

  it('finds by name in any case, or by package', () => {
    expect(shownRows('pick', worth, null, '  WEB ')?.map((r) => r.name)).toEqual(['Webtoons']);
    expect(shownRows('pick', worth, null, 'extension.en.kat')?.map((r) => r.name)).toEqual(['Katana']);
    expect(shownRows('pick', worth, null, '%$#')).toEqual([]);
  });
});

describe('countOf', () => {
  it('counts each list, and the store once it came', () => {
    expect(countOf('pick', worth, null)).toBe(3);
    expect(countOf('approved', worth, null)).toBe(1);
    expect(countOf('store', worth, null)).toBeNull();
    expect(countOf('store', worth, store)).toBe(8);
    expect(countOf('pick', null, null)).toBeNull();
  });
});

describe('tickedOf', () => {
  it('says none, some or every one shown is ticked', () => {
    const shown = worth.slice(0, 3).map((r) => r.pkg);
    expect(tickedOf(shown, new Set())).toBe('false');
    expect(tickedOf(shown, new Set([shown[0]]))).toBe('mixed');
    expect(tickedOf(shown, new Set(shown))).toBe('true');
  });

  it('counts only the ones shown', () => {
    const shown = [worth[0].pkg];
    expect(tickedOf(shown, new Set([worth[0].pkg, worth[3].pkg]))).toBe('true');
  });

  it('shows an empty list unticked', () => {
    expect(tickedOf([], new Set(['x']))).toBe('false');
  });
});

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const asks: TrackerAskRow[] = [
  { key: 'kitsu', name: 'Kitsu', libraries: 3, first: hoursAgo(50), last: hoursAgo(2) },
  { key: 'mangaupdates', name: 'MangaUpdates', libraries: 1, first: hoursAgo(5), last: hoursAgo(5) },
];

describe('shownAsks', () => {
  it('has nothing while the asks are still coming', () => {
    expect(shownAsks(null, '')).toBeNull();
  });

  it('finds by name in any case, and odd words find none', () => {
    expect(shownAsks(asks, '')).toHaveLength(2);
    expect(shownAsks(asks, '  KIT ')?.map((r) => r.name)).toEqual(['Kitsu']);
    expect(shownAsks(asks, 'updates')?.map((r) => r.name)).toEqual(['MangaUpdates']);
    expect(shownAsks(asks, '%$#')).toEqual([]);
  });
});

describe('isAskShow', () => {
  it('is the lists of names readers asked for, trackers and languages, and no list of sources', () => {
    expect(isAskShow('trackers')).toBe(true);
    expect(isAskShow('languages')).toBe(true);
    expect(isAskShow('pick')).toBe(false);
    expect(isAskShow('store')).toBe(false);
  });
});

describe('askFactsOf', () => {
  it('says how many libraries asked, first and last', () => {
    expect(askFactsOf(asks[0])).toBe(`Asked by 3 libraries · first ${ago(asks[0].first)} · last ${ago(asks[0].last)}`);
  });

  it('says one library, and a single time once', () => {
    expect(askFactsOf(asks[1])).toBe(`Asked by 1 library · first ${ago(asks[1].first)}`);
  });
});

describe('factsOf', () => {
  it('says nothing for a source no one has touched', () => {
    expect(factsOf(row('Plain', 'new'))).toBe('');
  });

  it('says one and many apart', () => {
    const one = row('One', 'approved', { asks: [{ note: '', at: '' }], libraries: 1 });
    expect(factsOf(one)).toBe('Asked by 1 library · In 1 library');
    const asks = [{ note: '', at: '' }, { note: '', at: '' }];
    const many = row('Many', 'off', { asks, libraries: 4, fails: 3, installed: true });
    expect(factsOf(many)).toBe('Asked by 2 libraries · In 4 libraries · Failed 3 checks in a row · Installed');
  });
});
