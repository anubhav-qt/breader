import { Modal } from '../../components/Modal';
import { IconAddBook, IconChevron, IconDownload, IconSearch } from '../../components/icons';
import './add.css';

interface Props {
  /** Add book, on the Books shelf. */
  onBooks: () => void;
  /** Browse, on the Manga shelf; null where the laptop has nowhere to find manga. */
  onManga: (() => void) | null;
  /** A reader's AniList, MyAnimeList or MangaBaka list, into My manga; null where the laptop has nowhere to find manga. */
  onList: (() => void) | null;
  onClose: () => void;
}

/** The + button's question, on either shelf: a book from a file or pasted, or manga from Browse. */
export function AddWhat({ onBooks, onManga, onList, onClose }: Props) {
  return (
    <Modal title="Add" onClose={onClose} width={510}>
      <div className="add-choices">
        <button type="button" className="add-choice" onClick={onBooks}>
          <IconAddBook />
          <span><b>Add Books/Manga</b></span>
          <IconChevron className="add-go" />
        </button>
        <button type="button" className="add-choice" disabled={!onManga} onClick={onManga ?? undefined}>
          <IconSearch />
          <span><b>Browse Manga</b>{!onManga && <span>Breader’s computer can’t look for manga right now.</span>}</span>
          <IconChevron className="add-go" />
        </button>
        {onList && (
          <button type="button" className="add-choice" onClick={onList}>
            <IconDownload />
            <span><b>Import from Connected Trackers like AniList</b></span>
            <IconChevron className="add-go" />
          </button>
        )}
      </div>
    </Modal>
  );
}
