/** How wide each waiting row's title is, so the list looks like chapters, not a grid. */
const WIDTHS = [62, 48, 74, 55, 68, 44, 71, 52];

/** A series' chapters on their way: rows shaped like the real ones, breathing. */
export function ChapterSkeleton() {
  return (
    <ol className="mds-chapters sk-list" aria-busy="true">
      <li className="sr-only">
        <span>Finding its chapters…</span>
      </li>
      {WIDTHS.map((w, i) => (
        <li key={i} className="sk-row" aria-hidden="true">
          <span className="mds-ch">
            <span className="sk sk-n" />
            <span className="sk sk-t" style={{ width: `${w}%` }} />
            <span className="sk sk-g" />
            <span className="sk sk-d" />
          </span>
        </li>
      ))}
    </ol>
  );
}
