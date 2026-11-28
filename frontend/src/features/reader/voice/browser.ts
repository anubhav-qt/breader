import type { Playing } from './speaker';
import { OTHER, UNDETERMINED } from './lang';

/*
 * The browser's own voices (the Web Speech API), for a book in a language Phonon has no voices for
 * (lang.ts), when the reader chooses them. They speak straight out of the browser: nothing to
 * download, no sound to hold, and only as good as the device's own voices.
 */

const synth = () => (typeof window !== 'undefined' ? window.speechSynthesis : undefined);

/** How long to wait for a browser that lists its voices only after a while (Chrome). */
const LIST_WAIT_MS = 1_500;

/** The browser's voices, once it has listed them. */
async function listed(): Promise<SpeechSynthesisVoice[]> {
  const s = synth();
  if (!s) return [];
  const now = s.getVoices();
  if (now.length) return now;
  return new Promise((resolve) => {
    const done = () => {
      window.clearTimeout(timer);
      s.removeEventListener('voiceschanged', done);
      resolve(s.getVoices());
    };
    const timer = window.setTimeout(done, LIST_WAIT_MS);
    s.addEventListener('voiceschanged', done);
  });
}

/** The language part of a voice's tag: fr for fr-CA, pt for pt_BR. */
const baseOf = (tag: string) => tag.toLowerCase().split(/[-_]/)[0];

/** The browser's voice for a language, its default one first, or null when it has none. */
export async function browserVoiceFor(code: string): Promise<SpeechSynthesisVoice | null> {
  if (code === UNDETERMINED || code === OTHER) return null;
  const fit = (await listed()).filter((v) => baseOf(v.lang) === code);
  if (!fit.length) return null;
  return fit.find((v) => v.default) ?? fit.find((v) => v.localService) ?? fit[0];
}

/**
 * Says a sentence in a browser voice, at `speed` (1 is its own pace). `marks` are where its words
 * end and how far through it each starts (narration.ts wordMarks): the browser says which word
 * it's on, and time() gives how far that is, as a clip's would.
 */
export function sayInBrowser(text: string, voice: SpeechSynthesisVoice, marks: Array<{ at: number; f: number }>, volume = 1, speed = 1): Playing {
  const s = synth()!;
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice;
  u.lang = voice.lang;
  u.rate = speed;
  u.volume = Math.max(0, Math.min(1, volume));
  let at = 0;
  let stopped = false;
  u.onboundary = (e) => {
    if (e.name === 'word' || e.name === undefined) at = e.charIndex;
  };
  const out: Playing = {
    done: null!,
    refusal: null,
    time: () => {
      const word = marks.find((m) => m.at > at);
      if (!word) return 1;
      return word.f;
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      s.cancel();
    },
  };
  out.done = new Promise((resolve) => {
    u.onend = () => resolve(stopped ? 'stopped' : 'ended');
    u.onerror = (e) => {
      if (stopped || e.error === 'interrupted' || e.error === 'canceled') {
        resolve('stopped');
        return;
      }
      out.refusal = e.error;
      resolve('refused');
    };
  });
  // Anything still in its queue (another tab's, a sentence cut short) goes first.
  s.cancel();
  s.speak(u);
  return out;
}

/**
 * Lets the browser speak later: called in the tap that starts it, as iPhones say nothing until a
 * tap has started speech once.
 */
export function unlockBrowserVoice() {
  const s = synth();
  if (!s) return;
  const u = new SpeechSynthesisUtterance('');
  u.volume = 0;
  s.speak(u);
}

/** Whether this browser can speak at all. */
export const browserSpeaks = () => !!synth() && typeof SpeechSynthesisUtterance !== 'undefined';
