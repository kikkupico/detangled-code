// Data orchestration for the map screen (MapView.tsx): every graph on this device — the
// ones the detangled CLI served — as a shape, never as content. Nothing here retains a
// parsed Graph or its YAML past the call that turns it into a shape; the explore route
// re-reads the graph when the reader actually opens it.
import { listLocalGraphEntries, loadLocalGraph } from "./storage";
import type { LocalGraphEntry } from "./storage";
import { parseGraph } from "./parseGraph";
import { computeSilhouette } from "./algorithms/silhouette";
import { deriveViewGraph } from "./viewGraph";
import { getCachedShape, setCachedShape } from "./shapeCache";

export type MapEntrySource = "device";

export interface MapEntry {
  id: string;
  title: string;
  source: MapEntrySource;
  path: string;
  span: number;
  nodeCount: number;
  hasMultipleComponents: boolean;
  /** When this graph joined the list, as an epoch ms, newest for the one saved last. What
   *  the map packs by, so it holds still while graphs are opened and closed. */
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

/** One device graph as a map entry, from the shape cache when it is current. */
function entryFor(e: LocalGraphEntry): MapEntry | null {
  const cached = getCachedShape(e.id, e.updatedAt);
  if (cached) return { id: e.id, title: e.title, source: "device", recency: e.createdAt, ...cached };
  const yaml = loadLocalGraph(e.id);
  if (yaml === null) return null;
  const shape = shapeOf(yaml);
  setCachedShape(e.id, { ...shape, sourceUpdatedAt: e.updatedAt });
  return { id: e.id, title: e.title, source: "device", recency: e.createdAt, ...shape };
}

/** Every graph on this device, most recently opened first, and the titles of any that
 *  can't be read: one damaged graph is left off the map, and takes nothing else with it. */
export function loadMapEntries(): { entries: MapEntry[]; unreadable: string[] } {
  const entries: MapEntry[] = [];
  const unreadable: string[] = [];
  for (const e of listLocalGraphEntries()) {
    try {
      const entry = entryFor(e);
      if (entry) entries.push(entry);
    } catch {
      unreadable.push(e.title);
    }
  }
  return { entries, unreadable };
}

/** The map entry for one graph on this device, read fresh: for a graph that has just been
 *  saved, such as a pull request opened from the map. */
export function localMapEntry(id: string): MapEntry | null {
  const e = listLocalGraphEntries().find((x) => x.id === id);
  return e ? entryFor(e) : null;
}

/** Most recently opened first, then most recently saved. */
export const byOpened = (openedAt: Record<string, number>) => (a: MapEntry, b: MapEntry): number =>
  (openedAt[b.id] ?? 0) - (openedAt[a.id] ?? 0) || b.recency - a.recency || a.title.localeCompare(b.title);
