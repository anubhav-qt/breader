import { beforeEach, describe, expect, it, vi } from 'vitest';

/* Each picture's own bytes come back as they went in; a file that isn't one is refused, as a browser would. */
vi.mock('./pictures', () => ({
  smallPicture: async (file: File) => {
    if (!file.name.endsWith('.png')) throw new Error('not a picture');
    return file;
  },
}));

let draft: typeof import('./draft');
beforeEach(async () => {
  vi.restoreAllMocks();
  vi.resetModules();
  draft = await import('./draft');
});

const file = (name: string, type = 'image/png') => new File([name], name, { type });
const shot = (words: string) => new Blob([words], { type: 'image/webp' });
const names = () => draft.allPictures(draft.readDraft().draft).map((p) => (p.blob as File).name ?? 'screenshot');

describe('the draft', () => {
  it('starts as an empty request', () => {
    expect(draft.readDraft()).toEqual({ draft: { kind: 'feature', body: '', shot: null, pictures: [], picks: {} }, coming: 0, sending: false, error: null });
  });

  it('becomes a bug with its screenshot first and Where filled in, keeping what was written, picked and added', async () => {
    draft.changeDraft({ body: 'It jumps', picks: { where: 'manga', often: 'once' } });
    await draft.addPictures([file('mine.png')]);
    draft.startBug('reading', shot('a'));
    const now = draft.readDraft().draft;
    expect(now.kind).toBe('bug');
    expect(now.body).toBe('It jumps');
    expect(now.picks).toEqual({ where: 'reading', often: 'once' });
    expect(names()).toEqual(['screenshot', 'mine.png']);
  });

  it('has one screenshot at a time: a new one takes the old one’s place, and the old one is let go of', async () => {
    const freed = vi.spyOn(URL, 'revokeObjectURL');
    await draft.addPictures([file('mine.png')]);
    draft.startBug('reading', shot('first'));
    const first = draft.readDraft().draft.shot!;
    const second = shot('second');
    draft.startBug('library', second);
    expect(draft.readDraft().draft.shot!.blob).toBe(second);
    expect(names()).toEqual(['screenshot', 'mine.png']);
    expect(freed.mock.calls).toEqual([[first.url]]);
  });

  it('drops the old screenshot too when the new one couldn’t be taken', () => {
    draft.startBug('reading', shot('first'));
    draft.startBug('browse', null);
    expect(draft.readDraft().draft.shot).toBeNull();
    expect(draft.readDraft().draft.picks.where).toBe('browse');
    expect(draft.readDraft().error).toBeNull();
  });

  it('adds pictures in the order they came, and says which one isn’t a picture', async () => {
    await draft.addPictures([file('one.png'), file('notes.txt', 'text/plain'), file('two.png')]);
    expect(names()).toEqual(['one.png', 'two.png']);
    expect(draft.readDraft().error).toBe('“notes.txt” isn’t a picture.');
    await draft.addPictures([file('photo.heic', 'image/heic')]);
    expect(draft.readDraft().error).toBe('Can’t open “photo.heic”.');
    draft.changeDraft({ body: 'x' });
    expect(draft.readDraft().error).toBeNull();
  });

  it('says how many pictures are still coming', async () => {
    const adding = draft.addPictures([file('one.png'), file('two.png')]);
    expect(draft.readDraft().coming).toBe(2);
    await adding;
    expect(draft.readDraft().coming).toBe(0);
  });

  it('takes off the screenshot or a picture alone, and lets go of it', async () => {
    const freed = vi.spyOn(URL, 'revokeObjectURL');
    await draft.addPictures([file('one.png'), file('two.png')]);
    draft.startBug('library', shot('a'));
    const [screenshot, one] = draft.allPictures(draft.readDraft().draft);
    draft.removePicture(one.id);
    expect(names()).toEqual(['screenshot', 'two.png']);
    draft.removePicture(screenshot.id);
    expect(names()).toEqual(['two.png']);
    expect(freed.mock.calls).toEqual([[one.url], [screenshot.url]]);
  });
});
