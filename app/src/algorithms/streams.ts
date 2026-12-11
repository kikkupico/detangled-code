import type { Graph } from "../types";
import type { LayoutResult } from "../layoutDAG";
import type { LayoutAlgorithm } from "./types";
import { routeEdgesWithRepulsion } from "./routing";
import { tightenDepths } from "./layered";
import { buildClusterPaths, clusterGap, computeClusterGhosts, enforceClusterContiguity, makeHalfWidth, makeWallOf, projectClusterRow, applyGroupLayoutDepths } from "./grouping";

export interface StreamsOpts {
  laneGap: number;
  inLaneGap: number;
  sortMode: 'order' | 'barycenter' | 'orderThenBarycenter';
}

export const streamsAlgorithm: LayoutAlgorithm<StreamsOpts> = {
  name: "tight",
  defaults: {
    laneGap: 120,
    inLaneGap: 80,
    sortMode: 'orderThenBarycenter',
  },
  schema: {
    laneGap: { kind: 'number', min: 20, max: 200, step: 10, label: 'Lane Gap' },
    inLaneGap: { kind: 'number', min: 10, max: 100, step: 5, label: 'In-Lane Gap' },
    sortMode: { kind: 'select', options: ['order', 'barycenter', 'orderThenBarycenter'], label: 'Sort Mode' },
  },
  layout(graph: Graph, opts: StreamsOpts): LayoutResult {
    const vSpacing = opts.laneGap;
    const hSpacing = opts.inLaneGap;
    const paddingTop = 40;

    // Sink side-chains next to their targets (fishbone bones, etc.).
    graph = tightenDepths(graph);
    if (graph.boxes) applyGroupLayoutDepths(graph.nodes, graph.boxes);

    // Group clusters: members of an expanded group stay contiguous within each lane,
    // and lane-neighbors straddling box borders get extra spacing. Ghosts reserve room
    // on lanes a box spans without members; they get positions but never layoutNodes.
    const clusterPaths = buildClusterPaths(graph);
    const ghostRows = computeClusterGhosts(clusterPaths, (id) => graph.nodes[id]?.depth);

    // Group by depth (lanes)
    const byDepth: Record<number, string[]> = {};
    let maxDepth = 0;
    for (const node of Object.values(graph.nodes)) {
      const d = node.depth;
      if (!byDepth[d]) byDepth[d] = [];
      byDepth[d].push(node.id);
      maxDepth = Math.max(maxDepth, d);
    }

    const positions: Record<string, { x: number; y: number }> = {};
    const orderedByDepth: Record<number, string[]> = {};

    for (let d = 0; d <= maxDepth; d++) {
      const ids = byDepth[d] || [];
      const y = paddingTop + d * vSpacing;

      // Calculate barycenters for sorting if needed
      const barycenters = new Map<string, number>();
      if (opts.sortMode !== 'order') {
        for (const id of ids) {
          const parentXs: number[] = [];
          for (const pid of graph.nodes[id].parents) {
            if (positions[pid]) parentXs.push(positions[pid].x);
          }
          if (parentXs.length === 0 && graph.boxes) {
            const box = graph.boxes.find((b) => b.memberIds.includes(id));
            if (box) {
              for (const pid of box.parents) {
                if (positions[pid]) parentXs.push(positions[pid].x);
              }
              for (const gpid of box.boxParents) {
                const pbox = graph.boxes.find((b) => b.groupId === gpid);
                if (pbox) {
                  const pplaced = pbox.memberIds
                    .map((m) => positions[m]?.x)
                    .filter((x): x is number => x !== undefined);
                  if (pplaced.length > 0) {
                    parentXs.push(pplaced.reduce((s, x) => s + x, 0) / pplaced.length);
                  }
                }
              }
            }
          }
          barycenters.set(
            id,
            parentXs.length > 0 ? parentXs.reduce((s, x) => s + x, 0) / parentXs.length : 0,
          );
        }
      }


      // Sort within lane
      ids.sort((a, b) => {
        const nodeA = graph.nodes[a];
        const nodeB = graph.nodes[b];
        
        if (opts.sortMode === 'order') {
          return (nodeA.order ?? 0) - (nodeB.order ?? 0) || a.localeCompare(b);
        } else if (opts.sortMode === 'barycenter') {
          return barycenters.get(a)! - barycenters.get(b)! || a.localeCompare(b);
        } else {
          // orderThenBarycenter
          const orderDiff = (nodeA.order ?? 0) - (nodeB.order ?? 0);
          if (orderDiff !== 0) return orderDiff;
          return barycenters.get(a)! - barycenters.get(b)! || a.localeCompare(b);
        }
      });

      // Provisional lane order + uniform positions — the next lane's barycenters read
      // these; the cluster-aware final ordering and spacing happen after the loop.
      const laneOrder = projectClusterRow([...ids, ...(ghostRows.get(d) ?? [])], clusterPaths);
      orderedByDepth[d] = laneOrder;
      const rowWidth = (laneOrder.length - 1) * hSpacing;
      const startX = -rowWidth / 2;
      for (let i = 0; i < laneOrder.length; i++) {
        positions[laneOrder[i]] = { x: startX + i * hSpacing, y };
      }
    }

    // Cluster pass: give sibling blobs one global left-right order across all lanes,
    // then re-assign each lane's X with widened gaps at blob borders.
    enforceClusterContiguity(orderedByDepth, maxDepth, clusterPaths);
    const wallOf = makeWallOf(clusterPaths);
    const halfWidthOf = makeHalfWidth(graph);
    for (let d = 0; d <= maxDepth; d++) {
      const laneOrder = orderedByDepth[d] || [];
      const y = paddingTop + d * vSpacing;
      const gaps: number[] = [];
      for (let i = 1; i < laneOrder.length; i++) {
        gaps.push(clusterGap(clusterPaths, wallOf, laneOrder[i - 1], laneOrder[i], hSpacing, halfWidthOf));
      }
      const rowWidth = gaps.reduce((a, b) => a + b, 0);
      let x = -rowWidth / 2;
      for (let i = 0; i < laneOrder.length; i++) {
        positions[laneOrder[i]] = { x, y };
        x += gaps[i] ?? 0;
      }
    }
    // Global centering
    let minX = Infinity, maxX = -Infinity;
    for (const pos of Object.values(positions)) {
      minX = Math.min(minX, pos.x);
      maxX = Math.max(maxX, pos.x);
    }
    const w = Math.max(360, (maxX - minX) + 80);
    const globalShift = w / 2 - (minX + maxX) / 2;
    for (const pos of Object.values(positions)) pos.x += globalShift;
    const h = (maxDepth + 1) * vSpacing + 2 * paddingTop;

    const layoutNodes: LayoutResult["layoutNodes"] = [];
    for (let d = 0; d <= maxDepth; d++) {
      const ids = orderedByDepth[d] || [];
      let realIdx = 0;
      for (const id of ids) {
        if (!graph.nodes[id]) continue; // cluster ghost — scaffolding only
        layoutNodes.push({ id, x: positions[id].x, y: positions[id].y, indexInRow: realIdx++ });
      }
    }

    // Long edges get repulsion waypoints so they bend around intermediate
    // lanes instead of cutting straight through their nodes.
    const edgesArr = routeEdgesWithRepulsion(graph, positions, {
      hSpacing,
      vSpacing,
      nodeRadius: 20,
      paddingTop,
    });

    return { layoutNodes, edges: edgesArr, width: w, height: h };
  }
};
