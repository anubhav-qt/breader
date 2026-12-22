import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { IconCaret, IconCheck } from '../../components/icons';
import { RequestedTag } from '../../components/Request';
import type { Elements } from '../../lib/elements';
import { byLang } from '../../lib/mangadex';
import { keepLangs } from '../../lib/mangaLangs';
import { pickedName, sourceLangName, withLang } from './sourceLangs';
import '../gallery/groups.css';
import './manga.css';

interface Props {
  /** The languages offered. Any other ticked is listed too, so it can be unticked. */
  all: string[];
  /** Those ticked. */
  langs: string[];
  className: string;
  /** Languages asked for and not here yet, listed after the rest. */
  asked?: string[];
  /** The menu's foot, under the list. */
  children?: Elements;
}

/**
 * The languages the reader reads manga in (lib/mangaLangs.ts), in the library's dropdown look: the
 * same pick in Browse and in its Sources window. One or more ticked; it stays open while they are,
 * until a tap outside it, Tab past it or Escape.
 */
export function LanguagePick({ all, langs, className, asked = [], children }: Props) {
  const [open, setOpen] = useState(false);
  /** Those ticked as it opened: each keeps its row until it closes, unticked or not. */
  const [tickedAtOpen, setTickedAtOpen] = useState<string[]>([]);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();

  // A tap anywhere else closes it.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', away);
    return () => window.removeEventListener('pointerdown', away);
  }, [open]);

  // Opened, the first one ticked takes the focus, so it's in sight and the arrows start there.
  useLayoutEffect(() => {
    if (!open || !menu.current) return;
    const ticked = menu.current.querySelector<HTMLElement>('[role="checkbox"][aria-checked="true"]');
    const first = menu.current.querySelector<HTMLElement>('[role="checkbox"]');
    (ticked ?? first)?.focus();
  }, [open]);

  // A double click opens it once: its second click would only close it again.
  const toggle = (e: MouseEvent<HTMLButtonElement>) => {
    if (e.detail > 1) return;
    setTickedAtOpen(langs);
    setOpen(!open);
  };

  // The keyboard moved on to something else: closed, so it covers nothing.
  const onLeave = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.relatedTarget) return;
    if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
  };

  // Escape closes the menu alone, not the window, and goes back to its button.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape') return;
    if (!open) return;
    e.stopPropagation();
    setOpen(false);
    button.current?.focus();
  };

  // The arrows go from language to language; the menu's foot keeps its own keys.
  const onArrow = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="checkbox"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    let to = -1;
    if (e.key === 'ArrowDown') to = (at + 1) % items.length;
    if (e.key === 'ArrowUp') to = (at - 1 + items.length) % items.length;
    if (e.key === 'Home') to = 0;
    if (e.key === 'End') to = items.length - 1;
    if (to < 0) return;
    e.preventDefault();
    items[to].focus();
  };

  let controls: string | undefined;
  if (open) controls = menuId;
  return (
    // Safari never focuses a button clicked, but what's around it: this box, so a click in it isn't leaving it.
    <div className={`groups-pick langs ${className}`} ref={wrap} tabIndex={-1} onKeyDown={onKey} onBlur={onLeave}>
      <button ref={button} type="button" className="groups-drop" aria-haspopup="true" aria-expanded={open} aria-controls={controls} onClick={toggle}>
        <span className="groups-name">{pickedName(langs)}</span>
        <IconCaret aria-hidden="true" />
      </button>
      {open && (
        <div ref={menu} id={menuId} className="groups-menu langs-menu" role="group" aria-label="Languages">
          <div className="langs-list" tabIndex={-1} onKeyDown={onArrow}>
            {byLang([...all, ...tickedAtOpen]).map((lang) => {
              const on = langs.includes(lang);
              return (
                <button key={lang} type="button" role="checkbox" aria-checked={on} tabIndex={-1} className="groups-item" onClick={() => keepLangs(withLang(langs, lang))}>
                  <span>{sourceLangName(lang)}</span>
                  {on && <IconCheck aria-hidden="true" />}
                </button>
              );
            })}
            {asked.map((name) => (
              <div key={name} className="groups-item langs-asked">
                <span>{name}</span>
                <RequestedTag />
              </div>
            ))}
          </div>
          {children}
        </div>
      )}
    </div>
  );
}
