import type { Graph, GraphNode } from "../types";
import type { LayoutResult } from "../layoutDAG";

/**
 * Partition a graph into weakly-connected components (treating edges as undirected).
 * Each returned Graph is a self-contained subgraph: parents/children are filtered to
 * only reference nodes within the component, roots/leaves are recomputed, and depths
 * are re-normalized so every component starts at depth 0.
 *
 * If the graph has a single component, the original graph is returned unchanged.
 */
export function splitIntoComponents(graph: Graph): Graph[] {
  const nodeIds = Object.keys(graph.nodes);
  if (nodeIds.length === 0) return [];

  const adj = new Map<string, Set<string>>();
  for (const id of nodeIds) adj.set(id, new Set());
  for (const id of nodeIds) {
    const node = graph.nodes[id];
    for (const c of node.children) {
      if (graph.nodes[c]) {
        adj.get(id)!.add(c);
        adj.get(c)!.add(id);
      }
    }
    for (const p of node.parents) {
      if (graph.nodes[p]) {
        adj.get(id)!.add(p);
        adj.get(p)!.add(id);
      }
    }
  }

  // Nodes sharing a group cluster must land in one component even without connecting
  // edges — a box spanning two side-by-side packed components would cover everything
  // between them. Star-link each top-level cluster through its first node.
  const clusterSeed = new Map<string, string>();
  for (const id of nodeIds) {
    const top = graph.nodes[id].groupPath?.[0];
    if (top === undefined) continue;
    const seed = clusterSeed.get(top);
    if (seed === undefined) {
      clusterSeed.set(top, id);
    } else {
      adj.get(seed)!.add(id);
      adj.get(id)!.add(seed);
    }
  }

  // Linked groups (via group-level parents/children or boxParents) must also land
  // in one component so they layout in DAG order rather than being packed side-by-side.
  if (graph.boxes && graph.boxes.length > 0) {
    const boxSeed = new Map<string, string>();
    for (const box of graph.boxes) {
      const validMember = box.memberIds.find((id) => graph.nodes[id]);
      if (validMember) boxSeed.set(box.groupId, validMember);
    }

    for (const box of graph.boxes) {
      const seed = boxSeed.get(box.groupId);
      if (!seed) continue;

      for (const pId of box.boxParents) {
        const pSeed = boxSeed.get(pId);
        if (pSeed) {
          adj.get(seed)!.add(pSeed);
          adj.get(pSeed)!.add(seed);
        }
      }

      for (const pId of box.parents) {
        if (graph.nodes[pId]) {
          adj.get(seed)!.add(pId);
          adj.get(pId)!.add(seed);
        }
      }

      for (const cId of box.children) {
        if (graph.nodes[cId]) {
          adj.get(seed)!.add(cId);
          adj.get(cId)!.add(seed);
        }
      }
    }
  }

  const visited = new Set<string>();
  const components: string[][] = [];
  for (const startId of nodeIds) {
    if (visited.has(startId)) continue;
    const componentIds: string[] = [];
    const stack = [startId];
    while (stack.length) {
      const id = stack.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      componentIds.push(id);
      for (const nbr of adj.get(id) ?? []) {
        if (!visited.has(nbr)) stack.push(nbr);
      }
    }
    components.push(componentIds);
  }

  if (components.length <= 1) return [graph];

  // Largest component first so the visual focus lands on the main subgraph.
  components.sort((a, b) => b.length - a.length);

  return components.map((ids) => {
    const idSet = new Set(ids);
    let minDepth = Infinity;
    for (const id of ids) minDepth = Math.min(minDepth, graph.nodes[id].depth);
    if (!isFinite(minDepth)) minDepth = 0;

    const nodes: Record<string, GraphNode> = {};
    for (const id of ids) {
      const orig = graph.nodes[id];
      nodes[id] = {
        ...orig,
        parents: orig.parents.filter((p) => idSet.has(p)),
        children: orig.children.filter((c) => idSet.has(c)),
        depth: orig.depth - minDepth,
      };
    }

    const roots: string[] = [];
    const leaves: string[] = [];
    for (const id of ids) {
      const n = nodes[id];
      if (n.parents.length === 0) roots.push(id);
      if (n.children.length === 0) leaves.push(id);
    }

    const compBoxes = graph.boxes
      ? graph.boxes
          .filter((b) => b.memberIds.some((id) => idSet.has(id)))
          .map((b) => ({
            ...b,
            memberIds: b.memberIds.filter((id) => idSet.has(id)),
            parents: b.parents.filter((id) => idSet.has(id)),
            children: b.children.filter((id) => idSet.has(id)),
            boxParents: b.boxParents.filter((pid) =>
              graph.boxes?.some(
                (pb) => pb.groupId === pid && pb.memberIds.some((id) => idSet.has(id)),
              ),
            ),
          }))
      : undefined;

    return { meta: graph.meta, nodes, roots, leaves, boxes: compBoxes };
  });
}

/**
 * Combine per-component layouts into a single LayoutResult, placing components
 * left-to-right with `gapX` pixels between them. Each component keeps its own
 * y-coordinates (they all share `paddingTop`-aligned origins).
 */
export function packLayouts(layouts: LayoutResult[], gapX: number): LayoutResult {
  if (layouts.length === 0) {
    return { layoutNodes: [], edges: [], width: 360, height: 360 };
  }
  if (layouts.length === 1) return layouts[0];

  let totalWidth = 0;
  let maxHeight = 0;
  const offsets: number[] = [];

  for (let i = 0; i < layouts.length; i++) {
    offsets.push(totalWidth);
    totalWidth += layouts[i].width;
    if (i < layouts.length - 1) totalWidth += gapX;
    maxHeight = Math.max(maxHeight, layouts[i].height);
  }

  const layoutNodes: LayoutResult["layoutNodes"] = [];
  const edges: LayoutResult["edges"] = [];

  for (let i = 0; i < layouts.length; i++) {
    const offset = offsets[i];
    const layout = layouts[i];
    for (const ln of layout.layoutNodes) {
      layoutNodes.push({ ...ln, x: ln.x + offset });
    }
    for (const edge of layout.edges) {
      edges.push({
        from: edge.from,
        to: edge.to,
        fromPos: { x: edge.fromPos.x + offset, y: edge.fromPos.y },
        toPos: { x: edge.toPos.x + offset, y: edge.toPos.y },
        waypoints: edge.waypoints.map((wp) => ({ x: wp.x + offset, y: wp.y })),
      });
    }
  }

  return { layoutNodes, edges, width: totalWidth, height: maxHeight };
}
