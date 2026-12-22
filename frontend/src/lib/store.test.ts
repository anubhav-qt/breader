import { beforeEach, describe, expect, it, vi } from 'vitest';
import { broken, connections, disk, fakeLocal, FULL, mend } from './fakeDisk';

vi.mock('idb-keyval', async () => (await import('./fakeDisk')).keyval);

/** The store as a page opened now has it. */
async function openPage() {
  vi.resetModules();
  return (await import('./store')).store;
}

beforeEach(() => {
  mend();
  vi.stubGlobal('localStorage', fakeLocal());
});

describe('reading', () => {
  it('gives what is kept, and nothing for what never was', async () => {
    disk.set('records', [1]);
    const store = await openPage();
    expect(await store.get('records')).toEqual([1]);
    expect(await store.get('reads')).toBeUndefined();
  });

  it('throws when it fails, rather than say nothing was kept, after another try on a new connection', async () => {
    disk.set('records', [1]);
    const store = await openPage();
    await store.get('records');
    const before = connections.count;
    broken.read = true;
    await expect(store.get('records')).rejects.toThrow('can’t be read');
    expect(connections.count).toBe(before + 1);
    expect(await store.find('records')).toBeUndefined();
    broken.read = false;
    expect(await store.get('records')).toEqual([1]);
  });

  it('works when only the first try fails', async () => {
    disk.set('records', [1]);
    const store = await openPage();
    await store.get('records');
    broken.read = true;
    const reading = store.get('records');
    queueMicrotask(() => queueMicrotask(() => { broken.read = false; }));
    await expect(reading).resolves.toEqual([1]);
  });
});

describe('a browser whose database won’t open', () => {
  beforeEach(() => { broken.open = true; });

  it('keeps everything in memory while the page is open, when it never kept anything here', async () => {
    const store = await openPage();
    expect(await store.get('records')).toBeUndefined();
    await store.save({ records: [1] });
    expect(await store.get('records')).toEqual([1]);
    expect(await store.set('file:a', 'text')).toBe(false);
    // It opens after all: this page's near-empty library still never goes over what's there.
    disk.set('records', [1, 2, 3]);
    broken.open = false;
    await store.save({ records: [9] });
    expect(disk.get('records')).toEqual([1, 2, 3]);
  });

  it('is trouble when it kept something here before, never an empty library', async () => {
    broken.open = false;
    await (await openPage()).save({ records: [1] });
    broken.open = true;
    const store = await openPage();
    await expect(store.get('records')).rejects.toThrow('won’t open');
    await expect(store.save({ records: [] })).rejects.toThrow('won’t open');
    broken.open = false;
    expect(await store.get('records')).toEqual([1]);
  });
});

describe('a full device', () => {
  it('says a file isn’t on the disk, and has it while the page is open', async () => {
    const store = await openPage();
    broken.write = FULL;
    expect(await store.set('file:a', 'text')).toBe(false);
    expect(await store.get('file:a')).toBe('text');
    broken.write = null;
    expect(await store.set('file:a', 'newer')).toBe(true);
    expect(disk.get('file:a')).toBe('newer');
  });

  it('keeps no copy of a list in memory, which would hide what another tab saves', async () => {
    const store = await openPage();
    await store.save({ records: [1] });
    broken.write = FULL;
    await expect(store.save({ records: [1, 2] })).rejects.toBe(FULL);
    disk.set('records', ['another tab’s']);
    expect(await store.get('records')).toEqual(['another tab’s']);
  });
});

describe('clearing', () => {
  it('lets no tab open before it save anything after, and a page opened since save again', async () => {
    const other = await openPage();
    const store = await openPage();
    await store.save({ records: [1] });
    await store.clear();
    expect(disk.size).toBe(0);
    for (const tab of [other, store]) {
      expect(tab.wasCleared()).toBe(true);
      await expect(tab.save({ records: [1] })).rejects.toThrow('closed on this device');
      expect(await tab.set('file:a', 'text')).toBe(false);
    }
    expect(disk.size).toBe(0);
    const later = await openPage();
    await later.save({ records: [2] });
    expect(disk.get('records')).toEqual([2]);
  });

  it('brings a Blob back as one', async () => {
    const store = await openPage();
    await store.set('cover:a', new Blob(['abc'], { type: 'image/png' }));
    const back = await store.get<Blob>('cover:a');
    expect(back?.type).toBe('image/png');
    expect(await back?.text()).toBe('abc');
  });
});
