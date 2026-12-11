import type { Graph } from "../types";
import type { TourStrategy } from "./types";

export const topologicalTour: TourStrategy = {
  name: "topological",
  buildSequence(graph: Graph): string[] {
    const sequence: string[] = [];
    const visited = new Set<string>();
    const temp = new Set<string>();

    function visit(id: string) {
      if (temp.has(id)) return; // Should not happen in a DAG
      if (visited.has(id)) return;
      // Skip IDs that don't exist in the graph (dangling parent refs in YAML)
      if (!graph.nodes[id]) return;

      temp.add(id);
      const node = graph.nodes[id];
      // Visit all parents first
      for (const pid of node.parents) {
        visit(pid);
      }
      temp.delete(id);
      visited.add(id);
      sequence.push(id);
    }

    // Start from roots
    const roots = [...graph.roots].sort();
    for (const rootId of roots) {
      visit(rootId);
    }

    // Catch any remaining nodes (orphans or cycles if any)
    const allIds = Object.keys(graph.nodes).sort();
    for (const id of allIds) {
      visit(id);
    }

    return sequence;
  }
};
