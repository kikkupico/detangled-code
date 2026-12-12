// The tour being stepped through, where the reader is in it, and whether tests come last.
import { useCallback, useMemo, useState } from "react";
import { getDetail } from "./graphDetail";
import type { MapSelection } from "./MapDetails";
import { defaultTourId, tourStops } from "./tours";

/** Which graph, which tour of it, and its stops in order. Where the reader is among them is
 *  the selection's to say. */
interface ActiveTour {
  entryId: string;
  tourId: string;
  stops: string[];
}

/** `detailTick` goes up when a graph's details load; `focusEntity` frames a tour's first
 *  stop. */
export function useTour(
  selection: MapSelection | null, detailTick: number, focusEntity: (entryId: string, nodeId: string | null) => void,
) {
  const [tour, setTour] = useState<ActiveTour | null>(null);
  // Where tests go in a reading order: after everything else, or each beside the code it
  // exercises. Tests last unless the reader switches, for this page; nothing is stored.
  const [testsLast, setTestsLast] = useState(true);

  const stopTour = useCallback(() => setTour(null), []);
  /** Going to a graph ends a tour of any other. */
  const stopTourElsewhere = useCallback(
    (entryId: string) => setTour((t) => (t?.entryId === entryId ? t : null)),
    [],
  );

  const startTour = useCallback((entryId: string, tourId: string) => {
    const detail = getDetail(entryId);
    if (!detail) return;
    const stops = tourStops(detail.graph, tourId, { testsLast });
    if (stops.length === 0) return;
    setTour({ entryId, tourId, stops });
    focusEntity(entryId, stops[0]);
  }, [focusEntity, testsLast]);

  // Moving the tests moves the stops of a tour already under way with them, so the
  // transport keeps walking the column the reader sees. Where the reader is stays put:
  // the transport reads its position off the selection.
  const toggleTestsLast = useCallback(() => {
    const next = !testsLast;
    setTestsLast(next);
    setTour((t) => {
      const detail = t ? getDetail(t.entryId) : null;
      return t && detail ? { ...t, stops: tourStops(detail.graph, t.tourId, { testsLast: next }) } : t;
    });
  }, [testsLast]);

  // Where the reader is along the column's order: the selected change, counted in the
  // loaded tour's order, or the default tour's when none is loaded. The column reads in
  // that same order (tourReadingOrder), so the count matches what the reader sees.
  const readingPosition = useMemo(() => {
    void detailTick;
    if (!selection) return null;
    const detail = getDetail(selection.entryId);
    if (!detail) return null;
    const stops = tour?.entryId === selection.entryId
      ? tour.stops
      : tourStops(detail.graph, defaultTourId(detail.graph), { testsLast });
    return { index: selection.nodeId ? stops.indexOf(selection.nodeId) : -1, total: stops.length };
  }, [selection, tour, detailTick, testsLast]);

  return { tour, testsLast, readingPosition, startTour, stopTour, stopTourElsewhere, toggleTestsLast };
}
