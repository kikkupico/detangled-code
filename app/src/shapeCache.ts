// The map's per-graph blob shapes (see algorithms/silhouette.ts), kept in memory.
// Computing a shape means a full layout pass plus a marching-squares trace; the point of
// this cache is that the map asks for a graph's shape many times in one visit.

export interface CachedShape {
  path: string;
  span: number;
  nodeCount: number;
  hasMultipleComponents: boolean;
  /** The source's updatedAt (cloud) or updatedAt (device) at the time this was computed —
      compare against the current value to decide whether the shape is still valid. */
  sourceUpdatedAt: number;
  cachedAt: number;
}

// For this page only: nothing is stored in the browser. A shape is computed once per
// graph per load, and reused while the page lives (a graph reopened, the map refitted).
const memo: Record<string, CachedShape> = {};

export function getCachedShape(id: string, sourceUpdatedAt: number): CachedShape | null {
  const entry = memo[id];
  if (!entry || entry.sourceUpdatedAt !== sourceUpdatedAt) return null;
  return entry;
}

export function setCachedShape(id: string, shape: Omit<CachedShape, "cachedAt">): void {
  memo[id] = { ...shape, cachedAt: Date.now() };
}

/** Drops cached shapes for graphs no longer in any list (deleted, unstarred-and-gone, etc.) —
    called once per map load after every source has been enumerated. */
export function pruneShapeCache(validIds: ReadonlySet<string>): void {
  for (const id of Object.keys(memo)) if (!validIds.has(id)) delete memo[id];
}
