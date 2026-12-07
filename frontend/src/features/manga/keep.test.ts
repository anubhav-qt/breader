import { describe, expect, it } from 'vitest';
import type { RemoteChapter } from '../../books/types';
import { keepable, keepStateOf, pickedWork, pickRun, type KeepView } from './keep';

const view = (more: Partial<KeepView> = {}): KeepView => ({ kept: {}, now: null, waiting: new Set(), missed: new Set(), ...more });

const chapter = (id: string, more: Partial<RemoteChapter> = {}): RemoteChapter => ({
  id,
  label: `Ch. ${id}`,
  title: null,
  number: Number(id),
  first: 0,
  pages: 20,
  external: null,
  groups: [],
  ...more,
});

describe('keepStateOf', () => {
  it('is idle when nothing is known of it', () => {
    expect(keepStateOf('1', view())).toEqual({ state: 'idle' });
  });

  it('is going, with how much is in, while it comes', () => {
    const now = { series: 's', chapter: '1', label: 'Ch. 1', done: 5, of: 20 };
    expect(keepStateOf('1', view({ now }))).toEqual({ state: 'going', share: 0.25 });
  });

  it('is going at nothing while its pages are still being counted', () => {
    const now = { series: 's', chapter: '1', label: 'Ch. 1', done: 0, of: 0 };
    expect(keepStateOf('1', view({ now }))).toEqual({ state: 'going', share: 0 });
  });

  it('is waiting while queued', () => {
    expect(keepStateOf('1', view({ waiting: new Set(['1']) }))).toEqual({ state: 'waiting' });
  });

  it('is done once kept whole, and idle when only part kept', () => {
    expect(keepStateOf('1', view({ kept: { 1: { pages: 20, bytes: 9, done: true } } }))).toEqual({ state: 'done' });
    expect(keepStateOf('1', view({ kept: { 1: { pages: 20, bytes: 9, done: false } } }))).toEqual({ state: 'idle' });
  });

  it('is failed when it did not come', () => {
    expect(keepStateOf('1', view({ missed: new Set(['1']) }))).toEqual({ state: 'failed' });
  });

  it('shows a fresh try over an old failure', () => {
    expect(keepStateOf('1', view({ waiting: new Set(['1']), missed: new Set(['1']) }))).toEqual({ state: 'waiting' });
  });

  it('shows coming over kept, as a part kept one is finished', () => {
    const now = { series: 's', chapter: '1', label: 'Ch. 1', done: 1, of: 2 };
    expect(keepStateOf('1', view({ now, kept: { 1: { pages: 2, bytes: 9, done: true } } })).state).toBe('going');
  });
});

describe('keepable', () => {
  it('leaves out chapters read on their publisher’s site', () => {
    expect(keepable({ id: 'md:1', pages: 20, external: null })).toBe(true);
    expect(keepable({ id: 'md:1', pages: 0, external: 'https://example.com/ch/1' })).toBe(false);
  });

  it('is only a chapter whose pages are known, or counted by its source', () => {
    expect(keepable({ id: 'md:1', pages: 0, external: null })).toBe(false);
    expect(keepable({ id: 'sw:1', pages: 0, external: null })).toBe(true);
  });
});

describe('pickRun', () => {
  const order = ['5', '4', '3', '2', '1'];

  it('picks every row between the last pick and this one, either way', () => {
    expect([...pickRun(new Set(['4']), order, '4', '2')].sort()).toEqual(['2', '3', '4']);
    expect([...pickRun(new Set(['2']), order, '2', '4')].sort()).toEqual(['2', '3', '4']);
  });

  it('keeps those picked already', () => {
    expect([...pickRun(new Set(['1']), order, '4', '3')].sort()).toEqual(['1', '3', '4']);
  });

  it('picks this one alone with no last pick', () => {
    expect([...pickRun(new Set(), order, null, '3')]).toEqual(['3']);
  });

  it('picks this one alone when the last pick is off the list', () => {
    expect([...pickRun(new Set(), order, '99', '3')]).toEqual(['3']);
  });

  it('picks one row when the run starts and ends on it', () => {
    expect([...pickRun(new Set(), order, '3', '3')]).toEqual(['3']);
  });

  it('never changes the set it was given', () => {
    const picked = new Set(['1']);
    pickRun(picked, order, '1', '5');
    expect([...picked]).toEqual(['1']);
  });
});

describe('pickedWork', () => {
  const chapters = [chapter('1'), chapter('2'), chapter('3'), chapter('4', { external: 'https://example.com' }), chapter('5')];

  it('downloads the new and failed ones and removes the kept ones, in reading order', () => {
    const v = view({ kept: { 2: { pages: 20, bytes: 1, done: true } }, missed: new Set(['3']), waiting: new Set(['5']) });
    const work = pickedWork(new Set(['5', '3', '2', '1', '4']), chapters, v);
    expect(work.get.map((c) => c.id)).toEqual(['1', '3']);
    expect(work.drop.map((c) => c.id)).toEqual(['2']);
  });

  it('leaves out picks no longer on the list', () => {
    const work = pickedWork(new Set(['gone']), chapters, view());
    expect(work.get).toEqual([]);
    expect(work.drop).toEqual([]);
  });

  it('does nothing with nothing picked', () => {
    expect(pickedWork(new Set(), chapters, view())).toEqual({ get: [], drop: [] });
  });
});
