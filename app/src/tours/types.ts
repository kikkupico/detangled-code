import type { Graph } from "../types";

export interface TourStrategy {
  name: string;
  buildSequence(graph: Graph, startNodeId?: string): string[];
}
