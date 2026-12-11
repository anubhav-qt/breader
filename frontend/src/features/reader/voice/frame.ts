/* A sentence's sound made ready to play: framed so its first sound is always heard. */

export interface Clip {
  audio: Float32Array;
  rate: number;
}

/**
 * 16-bit mono WAV, after `lead` samples of the faintest sound 16 bits can make (one step either
 * way, far below hearing): not silence, which some speakers and headphones turn themselves down for.
 */
export function wav(samples: Float32Array, rate: number, lead = 0): Blob {
  const n = lead + samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const text = (at: number, str: string) => { for (let i = 0; i < str.length; i++) v.setUint8(at + i, str.charCodeAt(i)); };
  text(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, 'data');
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < lead; i++) v.setInt16(44 + i * 2, Math.random() < 0.5 ? -1 : 1, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + (lead + i) * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
  return new Blob([buf], { type: 'audio/wav' });
}

/*
 * A new sound can take a moment to be heard: a phone or Safari starting it, a speaker coming back
 * up after the gap between two sentences. Chrome hands its speaker every sample, so it happens
 * after the browser, and whatever didn't make it was the sentence's first sound. The voices leave
 * quiet in front of it, but never the same, and played faster that quiet gets shorter (the old
 * voices lost their first sound at 210 ms). So at every speed, in every voice, a sentence starts
 * exactly this long before its first sound, as heard: quiet added in front when it has less, taken
 * off when it has more.
 */
const LEAD = 0.35;

/**
 * What's added in front comes off the quiet after the sentence's last sound, down to this much, so
 * the pause between two sentences, and the pace with it, stays the voice's own.
 */
const AFTER = 0.06;

/**
 * A sentence's sound as it's played at `speed`, LEAD before its first sound as heard, and where the
 * clip's own first sample falls in it (`shift`, in samples: less than nothing when quiet came off
 * the front).
 */
export function framed(clip: Clip, speed = 1) {
  const { audio: x, rate } = clip;
  const want = Math.round(LEAD * speed * rate);
  let own = 0;
  while (own < x.length && Math.abs(x[own]) < 0.01) own++;
  let after = 0;
  while (after < x.length - own && Math.abs(x[x.length - 1 - after]) < 0.01) after++;
  const lead = Math.max(0, want - own);
  const from = Math.max(0, own - want);
  const to = x.length - Math.min(lead, Math.max(0, after - Math.round(AFTER * speed * rate)));
  return { blob: wav(x.subarray(from, to), rate, lead), shift: lead - from };
}
