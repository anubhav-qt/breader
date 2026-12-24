import { useEffect, useRef, useState } from 'react';
import type { FeedbackPicture } from '@breader/shared/feedback';
import { BigPicture } from '../components/BigPicture';
import { whenInView } from '../lib/inView';
import type { Admin } from './types';

/** How tall a thumb is, in px; a strip of a page stops at the widest. */
const THUMB_H = 84;
const THUMB_W = { least: 40, most: 220 };

/** The pictures sent with a reader's feedback, small; each opens large. */
export function FeedbackPictures({ admin, id, pictures }: { admin: Admin; id: number; pictures: FeedbackPicture[] }) {
  const [large, setLarge] = useState<string | null>(null);
  return (
    <div className="adm-fb-pics">
      {pictures.map((p, n) => <Thumb key={n} admin={admin} id={id} n={n} size={p} onLarge={setLarge} />)}
      {large && <BigPicture url={large} onClose={() => setLarge(null)} />}
    </div>
  );
}

function thumbWidth({ w, h }: FeedbackPicture): number {
  const width = (w / h) * THUMB_H;
  return Math.round(Math.min(THUMB_W.most, Math.max(THUMB_W.least, width)));
}

interface ThumbProps {
  admin: Admin;
  id: number;
  n: number;
  size: FeedbackPicture;
  onLarge: (url: string) => void;
}

/** One picture, asked for once its row comes on screen, as only the admin's token gets it. */
function Thumb({ admin, id, n, size, onLarge }: ThumbProps) {
  const button = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    let made: string | null = null;
    const load = async () => {
      try {
        const picture = await admin.feedbackPicture(id, n);
        if (!live) return;
        made = URL.createObjectURL(picture);
        setUrl(made);
      } catch {
        // Its place stays, empty.
      }
    };
    const stop = whenInView(button.current!, () => void load());
    return () => {
      live = false;
      stop();
      if (made) URL.revokeObjectURL(made);
    };
  }, [admin, id, n]);

  return (
    <button ref={button} type="button" className="adm-fb-pic" style={{ width: thumbWidth(size), height: THUMB_H }} aria-label={`Picture ${n + 1}`} disabled={!url} onClick={() => url && onLarge(url)}>
      {url && <img src={url} alt="" />}
    </button>
  );
}
