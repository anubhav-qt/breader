import { Modal } from '../../components/Modal';
import type { ShelfItem } from '../../data/useLibrary';
import { importing, useImport } from './importState';
import './lists.css';

interface Props {
  /** The reader's series, to show each to check as it is in My manga. */
  books: ShelfItem[];
  onClose: () => void;
  /** Not the series on their list: out of My manga. */
  onRemove: (id: string) => void;
}

/** The series an import found by name alone, each kept or taken out; then those no site has. */
export function CheckList({ books, onClose, onRemove }: Props) {
  const { unsure, missing } = useImport();
  const rows = unsure.flatMap((u) => {
    const book = books.find((b) => b.id === u.id);
    if (!book) return [];
    return [{ book, listed: u.title }];
  });

  return (
    <Modal title="Check" onClose={onClose} width={460} className="il">
      {rows.length > 0 && (
        <ul className="il-rows">
          {rows.map(({ book, listed }) => (
            <li key={book.id} className="il-row">
              <span className="il-cover" style={{ backgroundImage: book.coverUrl ? `url("${book.coverUrl}")` : undefined }} aria-hidden="true" />
              <span className="il-names">
                <span className="il-title">{book.title}</span>
                {listed !== book.title && <span className="il-listed">{listed}</span>}
              </span>
              <button type="button" className="btn btn-quiet il-keep" onClick={() => importing.checked(book.id)}>Keep</button>
              <button
                type="button"
                className="btn btn-ghost il-remove"
                onClick={() => {
                  importing.checked(book.id);
                  onRemove(book.id);
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {missing.length > 0 && (
        <>
          <h3 className="il-head">Not found</h3>
          <ul className="il-missing">
            {missing.map((title, i) => <li key={`${i}-${title}`}>{title}</li>)}
          </ul>
        </>
      )}
      <div className="il-actions">
        <button type="button" className="btn btn-primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}
