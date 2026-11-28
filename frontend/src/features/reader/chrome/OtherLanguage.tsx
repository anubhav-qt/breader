import { useEffect, useRef, useState } from 'react';
import { browserSpeaks, browserVoiceFor } from '../voice/browser';
import { langName } from '../voice/lang';
import { MiddleCard } from './VoiceSheet';

/*
 * Play on a book in a language Phonon has no voices for (voice/lang.ts), or that the reader said is
 * Other: a small card says so. Where this browser has a voice of its own for that language, the
 * card offers it (voice/browser.ts). A language the reader gave can be changed from it.
 */

type Found = 'looking' | 'none' | 'found';

export function OtherLanguage({ code, onRead, onChange, onClose }: {
  code: string;
  onRead: () => void;
  /** Where the reader gave the language themselves: asks it again. */
  onChange?: () => void;
  onClose: () => void;
}) {
  const [found, setFound] = useState<Found>('looking');
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let on = true;
    if (!browserSpeaks()) {
      setFound('none');
      return;
    }
    void browserVoiceFor(code).then((v) => {
      if (!on) return;
      if (v) setFound('found');
      else setFound('none');
    });
    return () => { on = false; };
  }, [code]);
  // The button takes the focus once there is one.
  useEffect(() => { first.current?.focus(); }, [found]);

  const name = langName(code);
  let line = 'Language not supported yet by Breader.';
  if (name) line = `Reading aloud in ${name} isn’t supported yet.`;
  return (
    <MiddleCard title="Read aloud" first={first} onClose={onClose}>
      <p className="p-note">{line}</p>
      {found === 'found' && <button type="button" className="vs-go" ref={first} onClick={onRead}>Read with this device’s voice</button>}
      {found === 'none' && <button type="button" className="vs-go" ref={first} onClick={onClose}>OK</button>}
      {onChange && <button type="button" className="vs-go is-quiet" onClick={onChange}>Change language</button>}
    </MiddleCard>
  );
}
