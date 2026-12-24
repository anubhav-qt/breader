import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { PICK_WORDS } from '@breader/shared/feedback';
import { IconCaret, IconCheck } from '../../components/icons';
import type { Pick, PickValue } from './picks';
import '../gallery/groups.css';

/** How far the menu stays from its button, and from the screen's edges. */
const GAP = 6;
const EDGE = 8;

interface Props {
  pick: Pick;
  value?: PickValue;
  disabled: boolean;
  onPick: (value: PickValue) => void;
}

/**
 * One quick pick: a button with what's picked, or what it asks, and its choices in the library's
 * dropdown look. The one picked is ticked; picked again, it comes off.
 */
export function QuickPick({ pick, value, disabled, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  // Over the dialog, which would cut it off: under its button, or above it where there's no room.
  useLayoutEffect(() => {
    const el = menu.current;
    if (!open || !el) return;
    const place = () => {
      const at = button.current!.getBoundingClientRect();
      let top = at.bottom + GAP;
      if (top + el.offsetHeight > window.innerHeight - EDGE) top = at.top - GAP - el.offsetHeight;
      const right = window.innerWidth - el.offsetWidth - EDGE;
      el.style.top = `${Math.max(EDGE, top)}px`;
      el.style.left = `${Math.max(EDGE, Math.min(at.left, right))}px`;
    };
    place();
    const ticked = el.querySelector<HTMLElement>('[aria-checked="true"]');
    const first = el.querySelector<HTMLElement>('[role="menuitemradio"]');
    (ticked ?? first)?.focus({ preventScroll: true });
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  // A tap anywhere else closes it. Escape closes it alone, before the dialog hears of it.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const on = e.target as Node;
      if (!menu.current?.contains(on) && !button.current?.contains(on)) setOpen(false);
    };
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open]);

  // A double click opens it once: its second click would only close it again.
  const toggle = (e: MouseEvent<HTMLButtonElement>) => {
    if (e.detail > 1) return;
    setOpen(!open);
  };

  const choose = (v: PickValue) => {
    setOpen(false);
    button.current?.focus();
    onPick(v);
  };

  const onArrow = (e: KeyboardEvent<HTMLDivElement>) => {
    // Tab goes on from the button, inside the dialog.
    if (e.key === 'Tab') {
      setOpen(false);
      button.current?.focus();
      return;
    }
    const items = [...menu.current!.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    let to = -1;
    if (e.key === 'ArrowDown') to = (at + 1) % items.length;
    if (e.key === 'ArrowUp') to = (at - 1 + items.length) % items.length;
    if (e.key === 'Home') to = 0;
    if (e.key === 'End') to = items.length - 1;
    if (to < 0) return;
    e.preventDefault();
    items[to].focus();
  };

  let className = 'fb-pick';
  let shown = pick.label;
  let label = pick.label;
  if (value) {
    className += ' is-set';
    shown = PICK_WORDS[value];
    label = `${pick.label}: ${shown}`;
  }

  return (
    <>
      <button ref={button} type="button" className={className} aria-haspopup="menu" aria-expanded={open} aria-label={label} disabled={disabled} onClick={toggle}>
        <span>{shown}</span>
        <IconCaret aria-hidden="true" />
      </button>
      {open && createPortal(
        <div ref={menu} className="groups-menu fb-menu" role="menu" aria-label={pick.label} onKeyDown={onArrow}>
          {pick.of.map((v) => (
            <button key={v} type="button" role="menuitemradio" aria-checked={v === value} tabIndex={-1} className="groups-item" onClick={() => choose(v)}>
              <span>{PICK_WORDS[v]}</span>
              {v === value && <IconCheck aria-hidden="true" />}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
