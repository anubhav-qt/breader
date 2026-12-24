import type { ReactNode } from 'react';
import type { Category } from '../books/category';
import type { LibraryLabels } from '../data/labels';
import { IconCamera, IconCaret, IconPencil, IconSelect } from './icons';
import { LibraryEdit } from './LibraryEdit';
import { LibraryPick } from './LibraryPick';
import { LibrarySwitch } from './LibrarySwitch';
import { Logo } from './Logo';
import { ShelfSwitch } from './ShelfSwitch';
import { ThemeToggle } from './ThemeToggle';
import './header.css';
import type { Elements } from '../lib/elements';

/** browse: the Manga shelf's Browse (features/manga/Browse.tsx), opened from Add, not a tab. */
export type Tab = 'mine' | 'shelf' | 'public' | 'browse';

/** The + button, Add on either shelf: it asks books or manga (features/add/AddWhat.tsx). */
export interface PlusButton {
  run: () => void;
  /** Browse is open. */
  pressed: boolean;
}

interface Props {
  /** Books or manga: the libraries, their counts and the Add button are the category's. */
  category: Category;
  onCategory: (c: Category) => void;
  tab: Tab;
  counts: Record<'mine' | 'shelf' | 'public', number>;
  /** The names of the switch between libraries, and of the reader's own library. */
  labels: LibraryLabels;
  onTab: (t: Tab) => void;
  /** Asks books or manga, then opens Add book or Browse. */
  onAdd: () => void;
  /** The list of shared libraries (features/shared/LibraryMenu.tsx). */
  libraries: (close: () => void) => ReactNode;
  /** The reader's own library's dropdown, to rename it (features/shared/OwnLibraryMenu.tsx). */
  ownMenu: (close: () => void) => ReactNode;
  /** The shared libraries' list is open: the guide and an empty shared library open it too. */
  librariesOpen: boolean;
  onLibrariesOpen: (open: boolean) => void;
  /** The page is dark, picked by the sun-or-moon button or, until it's first tapped, by the device. */
  dark: boolean;
  onTheme: () => void;
  /** Takes a picture of the page and opens it on Report Bug (features/feedback). On phones it's in settings instead. */
  onScreenshot: () => void;
  /** Settings: manga's covers on their own, the library key, and logging in or out. */
  settings: Elements;
  /** Starts picking books to act on together, where the library showing has any: Select is greyed out where not. */
  onSelect?: () => void;
  /** An audiobook playing with its dialog closed: its play and pause, left of Select (features/audiobook). */
  audiobook?: Elements;
  /** While picking: the bar (BulkBar) that takes the place of books-or-manga and the + button. */
  bulk?: Elements;
  /** The 18+ switch (AdultSwitch), Browse's own on Browse: the first icon at the end. */
  adult?: Elements;
}

/** The shared ones' list opens from an arrow; on phones a pencil, as the button beside it has the arrow. */
function SharedIcon() {
  return (
    <>
      <IconCaret className="le-wide" />
      <IconPencil className="le-phone" />
    </>
  );
}

/**
 * The library header: the switch between the reader's own library, the shared ones and Public at
 * the start (one button for them on phones), with the pencil for the one showing; books-or-manga
 * and the + button, Select, light or dark, the camera and settings at the end. On phones books-or-manga floats at the bottom instead (ShelfSwitch).
 */
export function Header({ category, onCategory, tab, counts, labels, onTab, onAdd, libraries, ownMenu, librariesOpen, onLibrariesOpen, dark, onTheme, onScreenshot, settings, onSelect, bulk, audiobook, adult }: Props) {
  const plus: PlusButton = { run: onAdd, pressed: tab === 'browse' };

  return (
    <header className="hdr">
      <div className="hdr-start">
        <Logo />
        <div className="hdr-lib">
          <LibrarySwitch category={category} tab={tab} counts={counts} labels={labels} onTab={onTab} />
          {/* On phones, one button instead: it opens the other two. */}
          <LibraryPick category={category} tab={tab} counts={counts} labels={labels} onTab={onTab} />
          {/* The library showing's dropdown: a rename, or the shared ones' list, with the box for someone's key. */}
          {tab === 'mine' && <LibraryEdit label={`Rename ${labels.mine}`} menu={ownMenu} />}
          {tab === 'shelf' && (
            <LibraryEdit label="Shared libraries" icon={<SharedIcon />} menu={libraries} open={librariesOpen} onOpen={onLibrariesOpen} />
          )}
          {/* Nothing to rename in the feed: the pencil stays, greyed out, so nothing around it moves. */}
          {tab === 'public' && (
            <div className="le">
              <button type="button" className="btn btn-ghost hdr-icon le-btn" disabled aria-label="Rename" title="Rename">
                <IconPencil />
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="hdr-actions">
        {bulk ?? <ShelfSwitch category={category} onCategory={onCategory} plus={plus} />}
        {adult}
        {!bulk && audiobook}
        {/* Where there's nothing to pick it stays, greyed out, so nothing around it moves. */}
        {!bulk && (
          <button type="button" className="btn btn-ghost hdr-icon hdr-select" onClick={onSelect} disabled={!onSelect} aria-label="Select" title="Select">
            <IconSelect />
            {/* Its word too, where there's room: the ticked circle alone says little. */}
            <span className="hdr-word" aria-hidden="true">Select</span>
          </button>
        )}
        <ThemeToggle dark={dark} onToggle={onTheme} />
        <button type="button" className="btn btn-ghost hdr-icon hdr-camera" onClick={onScreenshot} aria-label="Report bug" title="Report bug">
          <IconCamera />
        </button>
        {settings}
      </div>
    </header>
  );
}
