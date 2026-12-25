// The tour the column is reading in, and whether tests come last.
import { useCallback, useState } from "react";
import { getDetail } from "./graphDetail";
import { tourStops } from "./tours";

/** Which graph, and which tour of it. Where the reader is in it is the selection's to say. */
interface ActiveTour {
  entryId: string;
  tourId: string;
}

/** `focusEntity` frames a tour's first stop. */
export function useTour(focusEntity: (entryId: string, nodeId: string | null) => void) {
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
    setTour({ entryId, tourId });
    focusEntity(entryId, stops[0]);
  }, [focusEntity, testsLast]);

  const toggleTestsLast = useCallback(() => setTestsLast((last) => !last), []);

  return { tour, testsLast, startTour, stopTour, stopTourElsewhere, toggleTestsLast };
}
