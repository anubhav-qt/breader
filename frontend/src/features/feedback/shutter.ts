import type { FeedbackWhere } from '@breader/shared/feedback';
import { readDraft, startBug } from './draft';
import './shutter.css';

/*
 * The camera button: the page is taken as it's seen, flashes white, and its picture flies into its
 * place in the dialog (Feedback.tsx). With less motion asked for, it's just there.
 */

/** Menus on their way out, and tips by the pointer, are hidden at once (shutter.css). */
const SHOOTING = 'is-shooting';
/** By then a menu has gone by itself. */
const MENUS_MS = 700;
/** A picture with nowhere to land, as the dialog never came, goes by itself. */
const STRAY_MS = 3000;

const FLASH_MS = 220;
const FLIGHT_MS = 460;

/** The picture over the page, waiting for the dialog. */
let flying: HTMLImageElement | null = null;

const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

async function pageTaken(): Promise<Blob | null> {
  try {
    const { takeScreenshot } = await import('./screenshot');
    return await takeScreenshot();
  } catch (e) {
    console.error(e);
    return null;
  }
}

/** Takes the page into a bug's draft. The dialog opens once this is done, picture or not. */
export async function shoot(where: FeedbackWhere) {
  const root = document.documentElement;
  root.classList.add(SHOOTING);
  window.setTimeout(() => root.classList.remove(SHOOTING), MENUS_MS);
  startBug(where, await pageTaken());
  const { shot } = readDraft().draft;
  if (!shot || still()) return;
  holdOver(shot.url);
  await flash();
}

function holdOver(url: string) {
  flying?.remove();
  const picture = document.createElement('img');
  picture.className = 'fb-fly';
  picture.alt = '';
  picture.src = url;
  document.body.append(picture);
  flying = picture;
  window.setTimeout(() => picture.remove(), STRAY_MS);
}

async function flash() {
  const white = document.createElement('div');
  white.className = 'fb-flash';
  document.body.append(white);
  await white.animate([{ opacity: 0.85 }, { opacity: 0 }], { duration: FLASH_MS, easing: 'ease-out' }).finished;
  white.remove();
}

/** The picture flies to `thumb`, its place in the dialog. Nothing where none is in the air. */
export async function land(thumb: HTMLImageElement) {
  const from = flying;
  if (!from) return;
  flying = null;
  thumb.style.opacity = '0';
  try {
    // It has no width until it's read.
    await thumb.decode();
    const { left, top } = placeOf(thumb);
    const size = Math.max(thumb.offsetWidth / window.innerWidth, thumb.offsetHeight / window.innerHeight);
    await from.animate([
      { transform: 'none', borderRadius: '0px' },
      { transform: `translate(${left}px, ${top}px) scale(${size})`, borderRadius: `${9 / size}px` },
    ], { duration: FLIGHT_MS, easing: 'cubic-bezier(.3, .9, .3, 1)', fill: 'forwards' }).finished;
  } catch {
    // Taken off, or the dialog closed, on the way.
  }
  thumb.style.opacity = '';
  from.remove();
}

/** Where it will be once the dialog has stopped growing in: by the layout, which no transform moves. */
function placeOf(el: HTMLElement): { left: number; top: number } {
  let left = 0;
  let top = 0;
  let at: HTMLElement | null = el;
  while (at) {
    left += at.offsetLeft;
    top += at.offsetTop;
    const parent = at.offsetParent as HTMLElement | null;
    if (parent) top -= parent.scrollTop;
    at = parent;
  }
  return { left, top };
}
