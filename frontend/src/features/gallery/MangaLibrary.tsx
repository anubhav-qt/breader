import type { ShelfItem } from '../../data/useLibrary';
import { ImportProgress } from '../lists/ImportProgress';
import { useImportMark } from '../lists/importState';
import { CoverCard } from './CoverCard';
import { pickedOf } from './picking';
import { Tile } from './Tile';
import type { SectionProps } from './types';

/*
 * Manga's library, by its covers, which matter more for manga than for books: the series being
 * read, big, then every other one as its cover, the one read last first.
 */

type Props = Omit<SectionProps, 'items'> & {
  books: ShelfItem[];
  /** The covers without their titles on them (the header's eye). */
  coversOnly: boolean;
};

export function MangaLibrary({ books, coversOnly, ...shared }: Props) {
  const [reading, ...rest] = books;
  // Only when series join or leave the wall do its covers glide to their new places.
  const layoutKey = rest.map((b) => b.key ?? b.id).join('|');
  // Found by name alone, it's dashed to check, as the covers below are.
  let heroClass = 'mg-hero';
  if (useImportMark(reading.id).unsure) heroClass += ' is-unsure';

  return (
    <>
      <section className="mg-top" aria-label="Reading now">
        <div className="gallery-top" />
        <Tile
          item={{ key: reading.key ?? reading.id, book: reading }}
          variant="hero"
          manga
          art
          enter={shared.enter}
          now={shared.now}
          radius={26}
          className={heroClass}
          open={(reading.key ?? reading.id) === shared.editingId}
          picked={pickedOf(shared.picked, [reading])}
          onOpen={shared.onOpen}
          onEdit={shared.onEdit}
          onKeep={shared.onKeep}
        />
      </section>
      <ImportProgress />
      {rest.length > 0 && (
        <section className="mg-wall" aria-label="Your manga">
          <div className="cv-wall">
            {rest.map((b) => (
              <CoverCard
                key={b.key ?? b.id}
                item={{ key: b.key ?? b.id, book: b }}
                words={!coversOnly}
                enter={shared.enter}
                open={(b.key ?? b.id) === shared.editingId}
                picked={pickedOf(shared.picked, [b])}
                layoutKey={layoutKey}
                onOpen={shared.onOpen}
                onEdit={shared.onEdit}
                onKeep={shared.onKeep}
              />
            ))}
          </div>
        </section>
      )}
    </>
  );
}
