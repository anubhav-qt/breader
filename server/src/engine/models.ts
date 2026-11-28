import { langOf } from '@breader/shared/voices';
import { speechModel } from '../speech/files.ts';
import type { Model } from './scheduler.ts';

/*
 * The engine's models, and what a worker holding one uses. The panel model measured 2026-11-07
 * (ADR 0002), native ONNX Runtime with its memory arena, after a few runs: 0.47 GB. Phonon, the
 * voice model (ADR 0005), held its whole process at about 380 MB on an M-series Mac with a voice
 * loaded and read (2026-11-28); each voice it holds adds a quarter of a megabyte. Rounded up.
 */

export const PANELS = 'panels';

/**
 * A voice's model: its language's (ADR 0006). Phonon 31M (English) took about 330 MB reading on
 * the Mac, each Phonon 40m about 355 MB (2026-11-28), so a 40m gets 25 MB more.
 */
export function voiceModel(voice: string): Model {
  const lang = langOf(voice);
  if (!lang) throw new Error(`No such voice: ${voice}`);
  if (lang === 'en') return { key: speechModel(lang), mb: 400 };
  return { key: speechModel(lang), mb: 425 };
}

export const panelModel: Model = { key: PANELS, mb: 500 };
