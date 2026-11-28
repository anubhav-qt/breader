import { useRef } from 'react';
import { LANG_CHOICES } from '../voice/lang';
import { MiddleCard } from './VoiceSheet';

/*
 * Play on a book whose language can't be told (voice/lang.ts): a small card asks it, Phonon's
 * languages and Other.
 */

export function AskLanguage({ onPick, onClose }: { onPick: (code: string) => void; onClose: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  // Once: a second tap while the card goes would start reading twice.
  const picked = useRef(false);
  const pick = (code: string) => {
    if (picked.current) return;
    picked.current = true;
    onPick(code);
  };
  return (
    <MiddleCard title="Book language" first={first} onClose={onClose}>
      <div className="vs-langs">
        {LANG_CHOICES.map((c, i) => (
          <button key={c.code} type="button" className="vs-go is-quiet" ref={i === 0 ? first : undefined} onClick={() => pick(c.code)}>{c.name}</button>
        ))}
      </div>
    </MiddleCard>
  );
}
