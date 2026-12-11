import type { Graph } from "./types";
import { routeEdgesWithRepulsion } from "./algorithms/routing";
import { applyGroupLayoutDepths } from "./algorithms/grouping";


export interface LayoutOptions {
  hSpacing: number;
  vSpacing: number;
  nodeRadius: number;
  paddingTop: number;
}

/** A point an edge is routed through. */
export interface LayoutWaypoint {
  x: number;
  y: number;
  /** A bundle's confluence point, shared by every edge converging on one node. Unlike a
   *  routing waypoint it is a fixed meeting place, so the track-separation pass must
   *  leave it alone — spreading these apart is precisely what a bundle is not. */
  trunk?: boolean;
}

export interface LayoutEdge {
  from: string;
  to: string;
  fromPos: { x: number; y: number };
  toPos: { x: number; y: number };
  waypoints: LayoutWaypoint[];
}

export interface LayoutResult {
  layoutNodes: { id: string; x: number; y: number; indexInRow: number }[];
  edges: LayoutEdge[];
  width: number;
  height: number;
  /**
   * Set only by layouts that bake a rotation into `layoutNodes` (e.g.
   * "lattice"). `edges` and `gridLines` stay in the PRE-rotation coordinate
   * frame — the edge port/y-monotone spline math in edgeRender.ts assumes
   * roughly-vertical flow, which only holds pre-rotation — so renderers must
   * wrap that geometry in an SVG group using `transform` to line it up with
   * the already-rotated node positions. `deg` is the bare rotation angle,
   * for renderers that need to counter-rotate text back upright.
   */
  rotate?: {
    transform: string;
    deg: number;
    /** The same transform as numbers — `translate(dx dy) rotate(deg cx cy)` — so a
     *  consumer can put a point through it without parsing the string back apart.
     *  What needs this is culling: deciding whether an edge is on screen means comparing
     *  its geometry against a viewport, and the geometry is in this frame while the
     *  viewport is in the node frame on the far side of the rotation. */
    cx: number;
    cy: number;
    dx: number;
    dy: number;
  };
  /** Decorative background grid (lattice layout only), in the same
   *  pre-rotation frame as `edges` — render inside the same `rotate` group. */
  gridLines?: {
    verticals: number[];
    horizontals: number[];
    xStart: number;
    xEnd: number;
    yStart: number;
    yEnd: number;
  };
}

// --- Graph classification ---

type GraphShape = "parallel-chains" | "tree" | "dense-dag";

function classifyGraph(graph: Graph): GraphShape {
  const nodes = Object.values(graph.nodes);
  const n = nodes.length;
  if (n === 0) return "tree";

  const hasOrder = nodes.some((nd) => nd.order !== undefined);

  // Connected components (undirected)
  const adj = new Map<string, Set<string>>();
  for (const nd of nodes) {
    if (!adj.has(nd.id)) adj.set(nd.id, new Set());
    for (const p of nd.parents) {
      if (graph.nodes[p]) {
        adj.get(nd.id)!.add(p);
        if (!adj.has(p)) adj.set(p, new Set());
        adj.get(p)!.add(nd.id);
      }
    }
  }

  const visited = new Set<string>();
  let components = 0;
  for (const nd of nodes) {
    if (visited.has(nd.id)) continue;
    components++;
    const stack = [nd.id];
    while (stack.length) {
      const id = stack.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      for (const neighbor of adj.get(id) ?? []) {
        if (!visited.has(neighbor)) stack.push(neighbor);
      }
    }
  }

  // Fan-in stats
  let totalParents = 0;
  let maxFanIn = 0;
  for (const nd of nodes) {
    const fi = nd.parents.filter((p) => graph.nodes[p]).length;
    totalParents += fi;
    maxFanIn = Math.max(maxFanIn, fi);
  }
  const avgFanIn = totalParents / n;

  // Parallel chains: order + multiple independent components + mostly linear
  if (hasOrder && components >= 2) {
    const branchNodes = nodes.filter(
      (nd) =>
        nd.children.length > 1 ||
        nd.parents.filter((p) => graph.nodes[p]).length > 1
    );
    if (branchNodes.length <= n * 0.2) return "parallel-chains";
  }

  // Tree-like: low fan-in
  if (avgFanIn <= 1.15 && maxFanIn <= 2) return "tree";

  return "dense-dag";
}

// --- Main layout function ---

export function layoutDAG(graph: Graph, opts: LayoutOptions): LayoutResult {
  const { hSpacing, vSpacing, nodeRadius, paddingTop } = opts;
  if (graph.boxes) applyGroupLayoutDepths(graph.nodes, graph.boxes);
  const shape = classifyGraph(graph);


  // Group by depth
  const byDepth: Record<number, string[]> = {};
  let maxDepth = 0;
  for (const node of Object.values(graph.nodes)) {
    const d = node.depth;
    if (!byDepth[d]) byDepth[d] = [];
    byDepth[d].push(node.id);
    maxDepth = Math.max(maxDepth, d);
  }

  // --- DFS-based initial ordering ---
  const dfsIndex = new Map<string, number>();
  let dfsCounter = 0;
  const dfsVisited = new Set<string>();
  const roots = [...graph.roots].sort((a, b) => a.localeCompare(b));

  function dfs(id: string) {
    if (dfsVisited.has(id) || !graph.nodes[id]) return;
    dfsVisited.add(id);
    dfsIndex.set(id, dfsCounter++);
    const children = [...graph.nodes[id].children].sort((a, b) =>
      a.localeCompare(b)
    );
    for (const c of children) dfs(c);
  }

  for (const r of roots) dfs(r);
  for (const id of Object.keys(graph.nodes).sort()) dfs(id);

  for (const d in byDepth) {
    byDepth[d].sort(
      (a, b) =>
        (dfsIndex.get(a) ?? Infinity) - (dfsIndex.get(b) ?? Infinity)
    );
  }

  // --- Barycenter crossing reduction ---
  type Ordering = Record<number, string[]>;

  function cloneOrdering(o: Ordering): Ordering {
    const c: Ordering = {};
    for (const d in o) c[d] = [...o[d]];
    return c;
  }

  function posMap(layer: string[]): Map<string, number> {
    const m = new Map<string, number>();
    layer.forEach((id, i) => m.set(id, i));
    return m;
  }

  function countCrossings(order: Ordering): number {
    let total = 0;
    for (let d = 0; d < maxDepth; d++) {
      const upper = order[d];
      const lower = order[d + 1];
      if (!upper || !lower) continue;
      const upperPos = posMap(upper);
      const lowerPos = posMap(lower);
      const layerEdges: [number, number][] = [];
      for (const uid of upper) {
        const uPos = upperPos.get(uid)!;
        for (const cid of graph.nodes[uid].children) {
          const lPos = lowerPos.get(cid);
          if (lPos !== undefined) layerEdges.push([uPos, lPos]);
        }
      }
      for (let i = 0; i < layerEdges.length; i++) {
        for (let j = i + 1; j < layerEdges.length; j++) {
          const [u1, v1] = layerEdges[i];
          const [u2, v2] = layerEdges[j];
          if ((u1 < u2 && v1 > v2) || (u1 > u2 && v1 < v2)) total++;
        }
      }
    }
    return total;
  }

  function reorderLayer(
    order: Ordering,
    depth: number,
    direction: "down" | "up"
  ) {
    const layer = order[depth];
    if (!layer || layer.length <= 1) return;
    const barycenters = new Map<string, number>();
    for (const id of layer) {
      const node = graph.nodes[id];
      const neighbors =
        direction === "down"
          ? node.parents.filter((p) => graph.nodes[p])
          : node.children.filter((c) => graph.nodes[c]);
      const refLayer =
        direction === "down" ? order[depth - 1] : order[depth + 1];
      if (!refLayer || neighbors.length === 0) {
        barycenters.set(id, layer.indexOf(id));
        continue;
      }
      const refPos = posMap(refLayer);
      let sum = 0,
        count = 0;
      for (const n of neighbors) {
        const p = refPos.get(n);
        if (p !== undefined) {
          sum += p;
          count++;
        }
      }
      barycenters.set(id, count > 0 ? sum / count : layer.indexOf(id));
    }
    const currentPos = posMap(layer);
    layer.sort((a, b) => {
      const diff = barycenters.get(a)! - barycenters.get(b)!;
      if (Math.abs(diff) > 1e-9) return diff;
      return currentPos.get(a)! - currentPos.get(b)!;
    });
  }

  // Vary sweep count by graph shape
  const sweepCount =
    shape === "parallel-chains" ? 2 : shape === "tree" ? 4 : 6;

  const bestOrder: Ordering = cloneOrdering(byDepth);
  let bestCrossings = countCrossings(bestOrder);
  const working: Ordering = cloneOrdering(byDepth);

  for (let sweep = 0; sweep < sweepCount; sweep++) {
    if (sweep % 2 === 0) {
      for (let d = 1; d <= maxDepth; d++) reorderLayer(working, d, "down");
    } else {
      for (let d = maxDepth - 1; d >= 0; d--)
        reorderLayer(working, d, "up");
    }
    const c = countCrossings(working);
    if (c < bestCrossings) {
      bestCrossings = c;
      for (const d in working) bestOrder[d] = [...working[d]];
    }
  }

  const orderedByDepth = bestOrder;

  // --- X-coordinate assignment ---
  // Preliminary width for null-position handling (root rows)
  let maxCount = 0;
  for (const ids of Object.values(orderedByDepth))
    maxCount = Math.max(maxCount, ids.length);
  const prelimW = Math.max(360, maxCount * hSpacing + 80);

  const positions: Record<string, { x: number; y: number }> = {};

  for (let d = 0; d <= maxDepth; d++) {
    const ids = orderedByDepth[d] || [];
    if (ids.length === 0) continue;
    const y = paddingTop + d * vSpacing;

    const entries: { id: string; x: number | null }[] = ids.map((id) => {
      const parentXs = graph.nodes[id].parents
        .filter((p) => positions[p])
        .map((p) => positions[p].x)
        .sort((a, b) => a - b);
      if (parentXs.length === 0) return { id, x: null };
      // Median (more robust than mean)
      const mid = Math.floor(parentXs.length / 2);
      const median =
        parentXs.length % 2 === 1
          ? parentXs[mid]
          : (parentXs[mid - 1] + parentXs[mid]) / 2;
      return { id, x: median };
    });

    // Fill null positions
    const nullCount = entries.filter((e) => e.x === null).length;
    if (nullCount === entries.length) {
      // All null (root layer) — even spacing
      const rowWidth = (ids.length - 1) * hSpacing;
      const startX = prelimW / 2 - rowWidth / 2;
      for (let i = 0; i < entries.length; i++) {
        entries[i].x = startX + i * hSpacing;
      }
    } else if (nullCount > 0) {
      let ni = 0;
      for (const e of entries) {
        if (e.x === null) {
          e.x = ((ni + 1) * prelimW) / (nullCount + 1);
          ni++;
        }
      }
    }

    // Remember desired center BEFORE spread (preserves parent alignment)
    const desiredCenter =
      entries.reduce((sum, e) => sum + e.x!, 0) / entries.length;

    // Spread pass: enforce minimum hSpacing
    for (let i = 1; i < entries.length; i++) {
      if (entries[i].x! < entries[i - 1].x! + hSpacing) {
        entries[i].x = entries[i - 1].x! + hSpacing;
      }
    }

    // Re-center around desired center (NOT canvas center).
    // This keeps chains vertically aligned with their parents.
    const rowMin = entries[0].x!;
    const rowMax = entries[entries.length - 1].x!;
    const actualCenter = (rowMin + rowMax) / 2;
    const shift = desiredCenter - actualCenter;
    for (const e of entries) e.x = e.x! + shift;

    for (let i = 0; i < entries.length; i++) {
      positions[entries[i].id] = { x: entries[i].x!, y };
    }
  }

  // Bottom-up refinement: shift nodes toward median of children x
  for (let d = maxDepth - 1; d >= 0; d--) {
    const ids = orderedByDepth[d] || [];
    if (ids.length <= 1) continue;
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      const childXs = graph.nodes[id].children
        .filter((c) => positions[c])
        .map((c) => positions[c].x)
        .sort((a, b) => a - b);
      if (childXs.length === 0) continue;

      const mid = Math.floor(childXs.length / 2);
      const idealX =
        childXs.length % 2 === 1
          ? childXs[mid]
          : (childXs[mid - 1] + childXs[mid]) / 2;

      const currentX = positions[id].x;
      const diff = idealX - currentX;
      if (Math.abs(diff) < 1) continue;

      const leftBound =
        i > 0 ? positions[ids[i - 1]].x + hSpacing : -Infinity;
      const rightBound =
        i < ids.length - 1 ? positions[ids[i + 1]].x - hSpacing : Infinity;

      let maxShift: number;
      if (diff > 0) {
        maxShift = Math.min(diff, (rightBound - currentX) / 2);
      } else {
        maxShift = Math.max(diff, (leftBound - currentX) / 2);
      }
      if ((diff > 0 && maxShift > 0) || (diff < 0 && maxShift < 0)) {
        positions[id].x += maxShift;
      }
    }
  }

  // --- Global centering ---
  // Compute actual bounding box and center the entire graph
  let minX = Infinity,
    maxX = -Infinity;
  for (const pos of Object.values(positions)) {
    minX = Math.min(minX, pos.x);
    maxX = Math.max(maxX, pos.x);
  }
  const contentWidth = maxX - minX;
  const w = Math.max(360, contentWidth + 80);
  const globalShift = w / 2 - (minX + maxX) / 2;
  for (const pos of Object.values(positions)) {
    pos.x += globalShift;
  }

  const h = (maxDepth + 1) * vSpacing + 2 * paddingTop;

  // Build layout nodes
  const layoutNodes: LayoutResult["layoutNodes"] = [];
  for (let d = 0; d <= maxDepth; d++) {
    const ids = orderedByDepth[d] || [];
    for (let i = 0; i < ids.length; i++) {
      layoutNodes.push({
        id: ids[i],
        x: positions[ids[i]].x,
        y: positions[ids[i]].y,
        indexInRow: i,
      });
    }
  }

  // --- Build edges with waypoints (node-repelling routing) ---
  const edgesArr = routeEdgesWithRepulsion(graph, positions, {
    hSpacing,
    vSpacing,
    nodeRadius,
    paddingTop,
  });

  return { layoutNodes, edges: edgesArr, width: w, height: h };
}
