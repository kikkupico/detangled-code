// The route, both ways: where the map is pointed is what the URL says. Back undoes a
// fly-to, a reload returns to the same place, and a region can be sent to someone.
import { useEffect, useRef } from "react";
import type { MapSelection } from "./MapDetails";

interface Options {
  selection: MapSelection | null;
  /** The place the URL names, and a count that goes up at each arrival (see MapView). */
  initialSelection: MapSelection | null;
  visit: number;
  /** The graphs are loaded, so a place can be looked for; and whether one is on the map. */
  loaded: boolean;
  hasGraph: (entryId: string) => boolean;
  /** Report where the map is now pointed. `push` gives it a history entry of its own. */
  onSelectionChange?: (sel: MapSelection | null, push: boolean) => void;
  /** Go where the URL says: a place, the bare map, or nowhere, when the graph it names is
   *  not on this map. All three have to be stable. */
  onArrive: (sel: MapSelection) => void;
  onBareMap: () => void;
  onMissing: () => void;
}

const keyOf = (sel: MapSelection | null) => (sel ? `${sel.entryId}::${sel.nodeId ?? ""}` : "");

export function useMapRoute({
  selection, initialSelection, visit, loaded, hasGraph, onSelectionChange, onArrive, onBareMap, onMissing,
}: Options): void {
  const selKey = keyOf(selection);
  const reportedRef = useRef<string | null>(null);
  /** Set while the URL names a place the map has not gone to yet. Reporting "nothing
   *  selected" then would wipe the address the map is about to be sent to, and leave an
   *  extra entry for Back to stop at on every reload. */
  const arrivingRef = useRef(initialSelection !== null);
  useEffect(() => {
    if (!onSelectionChange) return;
    const prev = reportedRef.current;
    if (prev === selKey || (arrivingRef.current && selection === null)) return;
    reportedRef.current = selKey;
    // A new graph is somewhere the reader chose to go, and gets its own history entry so
    // Back walks the reading path. So does a jump inside a graph: a link followed, a search
    // result, a tap on the map. Scrolling through one replaces instead: forty changes read
    // in a row should not cost forty presses of Back to leave.
    const newGraph = selection !== null && (prev === null || prev.split("::")[0] !== selection.entryId);
    const push = newGraph || Boolean(selection?.jump);
    // The section a link was followed out of need not be the one selected: several fit on
    // screen, and untethered the column scrolls without selecting. Back should return to it.
    const from = selection?.jump?.from;
    if (selection && !newGraph && from !== undefined) {
      onSelectionChange({ entryId: selection.entryId, nodeId: from }, false);
    }
    onSelectionChange(selection, push);
  }, [selKey, selection, onSelectionChange]);

  // The other direction: a URL arrived at (a fresh load, Back or Forward) says where to
  // point. Once per arrival, and reported back only when it changes the address: what the
  // URL already says is not a move of the reader's, and pushing it would cut off Forward.
  const appliedVisitRef = useRef<number | null>(null);
  useEffect(() => {
    if (!loaded || appliedVisitRef.current === visit) return;
    appliedVisitRef.current = visit;
    arrivingRef.current = false;

    if (!initialSelection) {
      // Back to the bare map. On a fresh load there is nothing to clear.
      if (visit === 0) return;
      reportedRef.current = "";
      onBareMap();
      return;
    }
    if (!hasGraph(initialSelection.entryId)) {
      reportedRef.current = "";
      onSelectionChange?.(null, false);
      onMissing();
      return;
    }
    reportedRef.current = keyOf(initialSelection);
    onArrive(initialSelection);
  }, [initialSelection, visit, loaded, hasGraph, onSelectionChange, onArrive, onBareMap, onMissing]);
}
