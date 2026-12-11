import type { Graph } from "../types";
import type { LayoutAlgorithm } from "./types";

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export interface GraphStats {
  n: number;
  maxLayerWidth: number;
  maxDepth: number;
  avgFanIn: number;
  edgeCount: number;
}

export function computeGraphStats(graph: Graph): GraphStats {
  const nodes = Object.values(graph.nodes);
  const n = nodes.length;
  if (n === 0) {
    return { n: 0, maxLayerWidth: 0, maxDepth: 0, avgFanIn: 0, edgeCount: 0 };
  }

  let maxDepth = 0;
  let edgeCount = 0;
  const layerCounts: Record<number, number> = {};

  for (const nd of nodes) {
    const validParents = nd.parents.filter((p) => graph.nodes[p]).length;
    edgeCount += validParents;
    maxDepth = Math.max(maxDepth, nd.depth);
    layerCounts[nd.depth] = (layerCounts[nd.depth] || 0) + 1;
  }

  let maxLayerWidth = 0;
  for (const d in layerCounts) {
    maxLayerWidth = Math.max(maxLayerWidth, layerCounts[d]);
  }

  return {
    n,
    maxLayerWidth,
    maxDepth,
    avgFanIn: edgeCount / n,
    edgeCount,
  };
}

/**
 * Horizontal gap between disconnected components when packed side-by-side.
 * Scales gently with √n so a small graph isn't dwarfed by gutters and a large
 * graph still has clear separation.
 */
export function computeComponentGap(graph: Graph): number {
  const stats = computeGraphStats(graph);
  return clamp(60 + 4 * Math.sqrt(stats.n), 60, 140);
}

/**
 * Compute layout opts adapted to the graph's shape, merged on top of the
 * algorithm's static defaults: lattice's single spacing value (it drives
 * both row and column gap) scales with maxLayerWidth and avgFanIn.
 *
 * Static `algo.defaults` remain unchanged — this layer just produces better
 * starting values. Dev-panel sliders can still override anything.
 */
export function computeAdaptiveOpts<Opts>(
  graph: Graph,
  algo: LayoutAlgorithm<Opts>
): Opts {
  const stats = computeGraphStats(graph);
  const overrides: Record<string, number> = {};

  // Wide layers mean many edges squeezed through each layer gap — give them
  // extra vertical room to untangle. Kicks in above 6-wide layers only, so
  // small graphs keep their compact spacing.
  const widthBoost = 6 * Math.max(0, stats.maxLayerWidth - 6);

  // Group blobs cap ~(48 + 24·nesting)px above/below their member rows; nested
  // blobs need extra vertical room or a blob can graze the row (or blob) below it.
  let maxGroupDepth = 0;
  for (const nd of Object.values(graph.nodes)) {
    maxGroupDepth = Math.max(maxGroupDepth, nd.groupPath?.length ?? 0);
  }
  const groupBoost = maxGroupDepth > 0 ? 16 + 32 * (maxGroupDepth - 1) : 0;

  if (algo.name === "lattice") {
    overrides.spacing = clamp(70 + 5 * stats.maxLayerWidth + 4 * stats.avgFanIn + widthBoost, 70, 160) + groupBoost;
  }

  return { ...(algo.defaults as object), ...overrides } as Opts;
}
