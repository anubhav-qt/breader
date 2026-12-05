import { describe, expect, it } from 'vitest';
import type { ExtensionAdminRow, ExtensionState } from '@breader/shared/extensions';
import { countOf, factsOf, shownRows, tickedOf } from './sourcesView';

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
    const shown = worth.slice(0, 3);
    expect(tickedOf(shown, new Set())).toBe('false');
    expect(tickedOf(shown, new Set([shown[0].pkg]))).toBe('mixed');
    expect(tickedOf(shown, new Set(shown.map((r) => r.pkg)))).toBe('true');
  });

  it('counts only the ones shown', () => {
    const shown = worth.slice(0, 1);
    expect(tickedOf(shown, new Set([shown[0].pkg, worth[3].pkg]))).toBe('true');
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
