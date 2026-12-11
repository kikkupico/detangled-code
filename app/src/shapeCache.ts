// Local cache of the map's per-graph blob shapes (see algorithms/silhouette.ts). Caches
// only derived, non-sensitive geometry — never decrypted graph content — so it's safe to
// keep in plain localStorage alongside the app's other client-side indexes (storage.ts).
// Computing a shape means a full layout pass plus a marching-squares trace; the point of
// this cache is that a repeat map visit skips that work for every graph whose content
// hasn't changed since it was last computed.

// Versioned: a cached shape is only comparable against others computed the same way, and
// the entry key (sourceUpdatedAt) can't detect that the derivation itself changed. Bump
// on any change to how mapData.ts's shapeOf builds a shape.
// Apart on the website, like the graphs themselves (storage.ts).
const SHAPE_CACHE_KEY = `${import.meta.env.MODE === "site" ? "detangled-demo" : "detangled"}:shape-cache:v3`;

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

// Parsed once per tab, not once per lookup.
//
// The map asks this for every graph it places, and a library of any size means the whole
// cache — every shape's path string, which is the bulk of it — was being read out of
// localStorage and JSON.parsed once per question, on the main thread, during the opening
// load. This module is the only writer, so the parsed copy cannot go stale behind us.
let memo: Record<string, CachedShape> | null = null;

function readCache(): Record<string, CachedShape> {
  if (memo) return memo;
  try {
    const raw = localStorage.getItem(SHAPE_CACHE_KEY);
    memo = raw ? JSON.parse(raw) : {};
  } catch {
    memo = {};
  }
  return memo!;
}

// Written on a trailing timer, for the same reason it is read from memory.
//
// The opening map load computes a shape per graph and warms this after each one. Writing
// through every time meant serialising the ENTIRE cache and handing it to localStorage
// once per graph — quadratic in the size of the library, synchronous, and landing in the
// middle of the one moment the reader is waiting on something. Coalescing the writes
// leaves one serialisation for the whole load.
//
// The in-memory copy is authoritative from the moment it changes, so nothing reads a
// stale shape in the meantime; the only thing at stake in a flush that never happens is
// that the NEXT visit recomputes a shape, which is what an empty cache means anyway.
let flushTimer: ReturnType<typeof setTimeout> | undefined;

function flush(): void {
  clearTimeout(flushTimer);
  flushTimer = undefined;
  if (!memo) return;
  try {
    localStorage.setItem(SHAPE_CACHE_KEY, JSON.stringify(memo));
  } catch { /* a full or blocked store just means no cache next time */ }
}

function writeCache(cache: Record<string, CachedShape>): void {
  memo = cache;
  if (flushTimer !== undefined) return;
  flushTimer = setTimeout(flush, 500);
}

// A tab being hidden or torn down is the last chance to keep the work that was done.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
}

/** A cached shape for `id`, or null if there's no entry or it's stale against `sourceUpdatedAt`. */
export function getCachedShape(id: string, sourceUpdatedAt: number): CachedShape | null {
  const entry = readCache()[id];
  if (!entry || entry.sourceUpdatedAt !== sourceUpdatedAt) return null;
  return entry;
}

export function setCachedShape(id: string, shape: Omit<CachedShape, "cachedAt">): void {
  const cache = readCache();
  cache[id] = { ...shape, cachedAt: Date.now() };
  writeCache(cache);
}

/** Drops cached shapes for graphs no longer in any list (deleted, unstarred-and-gone, etc.) —
    called once per map load after every source has been enumerated. */
export function pruneShapeCache(validIds: ReadonlySet<string>): void {
  const cache = readCache();
  let changed = false;
  for (const id of Object.keys(cache)) {
    if (!validIds.has(id)) {
      delete cache[id];
      changed = true;
    }
  }
  if (changed) writeCache(cache);
}
