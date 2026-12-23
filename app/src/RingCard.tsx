import type { ChangeInfo } from "./types";
import type { RingCluster } from "./ringLayout";
import { SourceLine } from "./OutsideUses";

const HOW = ["Uses the change", "One step further", "Two steps further"];

/** What one group on a ring holds: each place, with the line that ties it to the ring before. */
export default function RingCard({ cluster, reached, change, capped, onClose }: {
  cluster: RingCluster;
  /** Only these, when something is selected. */
  reached: Set<string> | null;
  change?: ChangeInfo;
  capped: boolean;
  onClose: () => void;
}) {
  const places = reached ? cluster.places.filter((p) => reached.has(p.id)) : cluster.places;
  return (
    <aside className="map-ring-card ambient amb-elevation-3 elevation-3" aria-label={`Code in ${cluster.label}`}>
      <header>
        <div>
          <strong>{cluster.label}</strong>
          <span>{HOW[cluster.ring - 1]}{capped ? " · not every file was read" : ""}</span>
        </div>
        <button type="button" onClick={onClose} aria-label="Close this list">×</button>
      </header>
      <ul className="outside-list">
        {places.map((p) => <SourceLine key={p.id} at={p} change={change} />)}
      </ul>
    </aside>
  );
}
