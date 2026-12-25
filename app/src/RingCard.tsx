import type { ChangeInfo } from "./types";
import { filesIn, type RingSlice } from "./ringLayout";
import { SourceLine } from "./OutsideUses";

const HOW = ["Uses the change", "One step further", "Two steps further"];

/** What one slice of a ring holds: each place, with the line that ties it to the ring before. */
export default function RingCard({ slice, reached, change, codebase, capped, onClose }: {
  slice: RingSlice;
  /** Only these, when something is selected. */
  reached: Set<string> | null;
  change?: ChangeInfo;
  /** Code files in the whole repository, if the graph says. */
  codebase?: number;
  capped: boolean;
  onClose: () => void;
}) {
  const places = reached ? slice.places.filter((p) => reached.has(p.id)) : slice.places;
  return (
    <aside className="map-ring-card ambient amb-elevation-3 elevation-3" aria-label={`Code in ${slice.label}`}>
      <header>
        <div>
          <strong>{slice.label}</strong>
          <span>{HOW[slice.ring - 1]}{codebase ? ` · ${filesIn(places)} of the codebase's ${codebase.toLocaleString("en")} code files` : ""}{capped ? " · not every file was read" : ""}</span>
        </div>
        <button type="button" onClick={onClose} aria-label="Close this list">×</button>
      </header>
      <ul className="outside-list">
        {places.map((p) => <SourceLine key={p.id} at={p} change={change} />)}
      </ul>
    </aside>
  );
}
