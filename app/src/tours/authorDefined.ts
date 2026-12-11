import type { Graph } from "../types";
import type { TourStrategy } from "./types";
import { topologicalTour } from "./topological";

export const authorDefinedTour: TourStrategy = {
  name: "authorDefined",
  buildSequence(graph: Graph, startNodeId?: string): string[] {
    if (graph.meta.tours.length > 0) {
      return graph.meta.tours[0].nodes;
    }
    return topologicalTour.buildSequence(graph, startNodeId);
  }
};
