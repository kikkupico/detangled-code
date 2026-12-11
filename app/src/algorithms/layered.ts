import type { Graph } from "../types";

/**
 * Shared types and helpers for the layered layouts: layer tightening and
 * per-layer position lookup.
 */

export type Ordering = Record<number, string[]>;

export interface DummyChain {
  from: string;
  to: string;
  chain: string[];
}

/* ------------------------------------------------------------------ */
/* Layer tightening                                                    */
/* ------------------------------------------------------------------ */

/**
 * Longest-path layering (what parseGraph computes) pins every root at depth
 * 0, so a side-chain feeding a deep node trails long edges from the top of
 * the canvas instead of sitting next to its target (a fishbone's "bones"
 * end up huddled in the top rows). Sink each node to just above its
 * shallowest child whenever that cannot increase total edge span, i.e. when
 * the node has at least as many child edges (which shrink) as parent edges
 * (which stretch). Nodes with an explicit `order` keep their temporal layer.
 * Layers left empty by sinking are compacted away.
 */
export function tightenDepths(graph: Graph): Graph {
  const nodes = Object.values(graph.nodes);
  const depth: Record<string, number> = {};
  for (const n of nodes) depth[n.id] = n.depth;

  let changed = true;
  let guard = 0;
  while (changed && guard++ < 1000) {
    changed = false;
    for (const n of nodes) {
      if (n.order !== undefined) continue;
      const childDepths = n.children
        .filter((c) => graph.nodes[c])
        .map((c) => depth[c]);
      if (childDepths.length === 0) continue;
      const parentCount = n.parents.filter((p) => graph.nodes[p]).length;
      if (childDepths.length < parentCount) continue;
      const target = Math.min(...childDepths) - 1;
      if (target > depth[n.id]) {
        depth[n.id] = target;
        changed = true;
      }
    }
  }

  const used = [...new Set(Object.values(depth))].sort((a, b) => a - b);
  const remap = new Map(used.map((d, i) => [d, i]));

  const newNodes: Graph["nodes"] = {};
  for (const n of nodes) {
    newNodes[n.id] = { ...n, depth: remap.get(depth[n.id])! };
  }
  return { ...graph, nodes: newNodes };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */
export function posMap(layer: string[]): Map<string, number> {
  const m = new Map<string, number>();
  layer.forEach((id, i) => m.set(id, i));
  return m;
}
