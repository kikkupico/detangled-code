// Data orchestration for the map screen (MapView.tsx): every graph on this device — the
// ones the detangled CLI served — as a shape, never as content. Nothing here retains a
// parsed Graph or its YAML past the call that turns it into a shape; the explore route
// re-reads the graph when the reader actually opens it.
import { listLocalGraphEntries, loadLocalGraph } from "./storage";
import type { LocalGraphEntry } from "./storage";
import { parseGraph } from "./parseGraph";
import { computeSilhouette } from "./algorithms/silhouette";
import { deriveViewGraph } from "./viewGraph";
import { getCachedShape, setCachedShape, pruneShapeCache } from "./shapeCache";

export type MapEntrySource = "device";

export interface MapEntry {
  id: string;
  title: string;
  source: MapEntrySource;
  path: string;
  span: number;
  nodeCount: number;
  hasMultipleComponents: boolean;
  /** When this graph was last opened (or, failing that, written), as an epoch ms. What
   *  the search box sorts its "Recent" suggestions by. */
  recency: number;
}

interface Shape {
  path: string;
  span: number;
  nodeCount: number;
  hasMultipleComponents: boolean;
}

const NOTHING_COLLAPSED: ReadonlySet<string> = new Set();

function shapeOf(yaml: string): Shape {
  const graph = parseGraph(yaml);
  // Silhouetted over the fully-expanded VIEW graph, not the raw one: a group is a
  // content-less container (types.ts), and letting it contribute its own disc alongside
  // the members it contains puts a bulge in the blob that nothing inside the graph
  // corresponds to. It also has to match, node for node, the layout graphDetail.ts lays
  // out for the zoomed-in tiers — that shared node set is what makes zooming in reveal
  // the inside of the very shape you were looking at, instead of swapping it for a
  // differently-derived one at the moment detail arrives.
  const s = computeSilhouette(deriveViewGraph(graph, NOTHING_COLLAPSED).graph);
  return { path: s.path, span: s.span, nodeCount: s.nodeCount, hasMultipleComponents: s.hasMultipleComponents };
}

const recencyOf = (e: LocalGraphEntry) => e.lastOpenedAt ?? e.createdAt ?? e.updatedAt ?? 0;

/** One device graph as a map entry, from the shape cache when it is current. */
function entryFor(e: LocalGraphEntry): MapEntry | null {
  const cached = getCachedShape(e.id, e.updatedAt);
  if (cached) return { id: e.id, title: e.title, source: "device", recency: recencyOf(e), ...cached };
  const yaml = loadLocalGraph(e.id);
  if (yaml === null) return null;
  const shape = shapeOf(yaml);
  setCachedShape(e.id, { ...shape, sourceUpdatedAt: e.updatedAt });
  return { id: e.id, title: e.title, source: "device", recency: recencyOf(e), ...shape };
}

/** The graphs the map shows first: all of them. A detangled run serves a handful of
 *  graphs, so there is no library large enough to be worth loading in tiers. */
export async function loadPriorityMapEntries(
  onEntry: (entry: MapEntry) => void,
): Promise<{ recentId: string | null; loadedIds: Set<string> }> {
  const entries = listLocalGraphEntries(); // most recently opened first
  const loadedIds = new Set<string>();
  const recentId = entries[0]?.id ?? null;
  for (const e of entries) {
    loadedIds.add(e.id);
    const entry = entryFor(e);
    if (entry) onEntry(entry);
  }
  return { recentId, loadedIds };
}

/** Everything else on the device. `tier` is kept for the map's zoom-out and search
 *  triggers; with one source both tiers load the same graphs. */
export async function loadRemainingMapEntries(
  onEntry: (entry: MapEntry) => void,
  loadedIds: Set<string>,
  _tier: "library" | "all",
): Promise<void> {
  void _tier;
  const validIds = new Set<string>();
  for (const e of listLocalGraphEntries()) {
    validIds.add(e.id);
    if (loadedIds.has(e.id)) continue;
    loadedIds.add(e.id);
    const entry = entryFor(e);
    if (entry) onEntry(entry);
  }
  pruneShapeCache(validIds);
}

/** The map entry for one graph on this device, read fresh: for a graph that has just been
 *  saved, such as a pull request opened from the map. */
export function localMapEntry(id: string): MapEntry | null {
  const e = listLocalGraphEntries().find((x) => x.id === id);
  return e ? entryFor(e) : null;
}
