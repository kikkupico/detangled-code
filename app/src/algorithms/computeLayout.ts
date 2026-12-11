import type { Graph } from "../types";
import type { LayoutResult } from "../layoutDAG";
import { latticeAlgorithm } from "./squareLattice";
import { computeAdaptiveOpts } from "./adaptive";

/**
 * Runs the lattice layout — the only one — over the whole graph. It packs
 * its own multi-component graphs internally (see
 * LayoutAlgorithm.packsOwnComponents): rotation doesn't commute with a flat
 * per-component x-offset, so it can't be composed from outside the way the
 * generic splitIntoComponents + packLayouts pipeline works for other
 * algorithms.
 */
export function computeActiveLayout(graph: Graph): LayoutResult {
  return latticeAlgorithm.layout(graph, computeAdaptiveOpts(graph, latticeAlgorithm));
}
