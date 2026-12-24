import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FEEDBACK_CHARS, SendFeedback } from '@breader/shared/feedback';

const post = vi.fn();
class ApiError extends Error {}
vi.mock('../../lib/api', () => ({ ApiError, api: { post: (...a: unknown[]) => post(...a) } }));
vi.mock('./sender', () => ({ feedbackSender: () => 'a-sender-of-this-browser' }));
vi.mock('./pictures', () => ({
  smallPicture: async (file: File) => file,
  bytesOf: async (blob: Blob) => btoa(await blob.text()),
}));

let draft: typeof import('./draft');
let send: typeof import('./send');
beforeEach(async () => {
  post.mockReset();
  post.mockResolvedValue({ ok: true });
  vi.unstubAllEnvs();
  vi.resetModules();
  draft = await import('./draft');
  send = await import('./send');
});

const picture = (words: string) => new File([words], `${words}.png`, { type: 'image/png' });
const canSend = () => send.canSend(draft.readDraft());

describe('what can be sent', () => {
  it('is some words, not none and not too many', () => {
    expect(canSend()).toBe(false);
    draft.changeDraft({ body: '   \n ' });
    expect(canSend()).toBe(false);
    draft.changeDraft({ body: 'Dark covers' });
    expect(canSend()).toBe(true);
    draft.changeDraft({ body: `  ${'x'.repeat(FEEDBACK_CHARS)}  ` });
    expect(canSend()).toBe(true);
    draft.changeDraft({ body: 'x'.repeat(FEEDBACK_CHARS + 1) });
    expect(canSend()).toBe(false);
  });

  it('is a picture alone, or the screenshot alone, but not with too many words', async () => {
    await draft.addPictures([picture('one')]);
    expect(canSend()).toBe(true);
    draft.changeDraft({ body: 'x'.repeat(FEEDBACK_CHARS + 1) });
    expect(canSend()).toBe(false);
    draft.startAfresh(draft.readDraft().draft);
    expect(canSend()).toBe(false);
    draft.startBug('library', new Blob(['shot']));
    expect(canSend()).toBe(true);
  });

  it('is not picks alone', () => {
    draft.changeDraft({ picks: { where: 'library', wish: 'new' } });
    expect(canSend()).toBe(false);
  });

  it('waits for pictures still coming', async () => {
    draft.changeDraft({ body: 'Look' });
    const adding = draft.addPictures([picture('one')]);
    expect(canSend()).toBe(false);
    await adding;
    expect(canSend()).toBe(true);
  });
});

describe('sending', () => {
  it('sends the words trimmed, with the build and the sender, and nothing that wasn’t picked or added', async () => {
    vi.stubEnv('VITE_RELEASE', 'abc123');
    draft.changeDraft({ body: '  Dark covers  ' });
    expect(await send.sendDraft()).toBe(true);
    expect(post.mock.calls).toEqual([['/v1/feedback', { kind: 'feature', body: 'Dark covers', release: 'abc123', sender: 'a-sender-of-this-browser' }, undefined]]);
  });

  it('sends the screenshot first, then the pictures, with the picks and longer to go in', async () => {
    await draft.addPictures([picture('one'), picture('two')]);
    draft.startBug('reading', new Blob(['shot']));
    await send.sendDraft();
    const [, sent, timeout] = post.mock.calls[0];
    expect(sent).toMatchObject({ kind: 'bug', body: '', picks: { where: 'reading' }, pictures: ['shot', 'one', 'two'].map(btoa) });
    expect(SendFeedback.safeParse(sent).success).toBe(true);
    expect(timeout).toBe(send.PICTURES_MS);
  });

  it('takes no more pictures while it’s on its way', async () => {
    let answer: (v: unknown) => void = () => {};
    post.mockReturnValue(new Promise((r) => { answer = r; }));
    draft.changeDraft({ body: 'It jumps' });
    const sending = send.sendDraft();
    await vi.waitFor(() => expect(post).toHaveBeenCalled());
    await draft.addPictures([picture('late')]);
    answer({ ok: true });
    expect(await sending).toBe(true);
    expect(draft.allPictures(draft.readDraft().draft)).toEqual([]);
  });

  it('starts empty once sent, of the same kind', async () => {
    draft.changeDraft({ kind: 'bug', body: 'It jumps', picks: { often: 'once' } });
    await draft.addPictures([picture('one')]);
    await send.sendDraft();
    expect(draft.readDraft()).toEqual({ draft: { kind: 'bug', body: '', shot: null, pictures: [], picks: {} }, coming: 0, sending: false, error: null });
  });

  it('keeps everything when it fails, and says why', async () => {
    draft.changeDraft({ body: 'Zoom per series' });
    await draft.addPictures([picture('one')]);
    const before = draft.readDraft().draft;
    post.mockRejectedValueOnce(new Error('offline'));
    expect(await send.sendDraft()).toBe(false);
    expect(draft.readDraft()).toEqual({ draft: before, coming: 0, sending: false, error: 'Can’t reach Breader. Try again in a minute.' });
    post.mockRejectedValueOnce(new ApiError('Too many at once.'));
    await send.sendDraft();
    expect(draft.readDraft().error).toBe('Too many at once.');
  });

  it('goes once, however often it’s pressed', async () => {
    draft.changeDraft({ body: 'Once' });
    const first = send.sendDraft();
    expect(await send.sendDraft()).toBe(false);
    expect(await first).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('keeps only the screenshot taken while it was on its way, and where', async () => {
    draft.changeDraft({ kind: 'bug', body: 'One', picks: { where: 'reading', often: 'once' } });
    await draft.addPictures([picture('one')]);
    const [added] = draft.readDraft().draft.pictures;
    const freed = vi.spyOn(URL, 'revokeObjectURL');
    const sending = send.sendDraft();
    const shot = new Blob(['later']);
    draft.startBug('library', shot);
    expect(await sending).toBe(false);
    const left = draft.readDraft();
    expect(left.draft).toEqual({ kind: 'bug', body: '', shot: left.draft.shot, pictures: [], picks: { where: 'library' } });
    expect(left.draft.shot!.blob).toBe(shot);
    expect(left.sending).toBe(false);
    expect(freed).toHaveBeenCalledWith(added.url);
  });
});
