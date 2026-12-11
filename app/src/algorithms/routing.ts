import type { Graph } from "../types";
import type { LayoutEdge, LayoutWaypoint } from "../layoutDAG";

export interface RoutingOpts {
  hSpacing: number;
  vSpacing: number;
  nodeRadius: number;
  paddingTop: number;
}

/**
 * Track separation: waypoints of different edges that land within `minSep`
 * of each other in the same layer collapse into a single visual line (the
 * repulsion router pushes them all to the same side of a node). Fan each
 * such cluster symmetrically around its mean so parallel edges stay
 * individually traceable.
 */
export function spreadWaypoints(edges: LayoutEdge[], minSep = 12): void {
  const byLayer = new Map<number, LayoutWaypoint[]>();
  for (const e of edges) {
    for (const wp of e.waypoints) {
      // A confluence point is shared on purpose — see LayoutWaypoint.trunk.
      if (wp.trunk) continue;
      const key = Math.round(wp.y);
      const group = byLayer.get(key);
      if (group) group.push(wp);
      else byLayer.set(key, [wp]);
    }
  }

  for (const group of byLayer.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.x - b.x);
    let i = 0;
    while (i < group.length) {
      let j = i;
      while (j + 1 < group.length && group[j + 1].x - group[j].x < minSep) j++;
      if (j > i) {
        const cluster = group.slice(i, j + 1);
        const mean = cluster.reduce((s, wp) => s + wp.x, 0) / cluster.length;
        cluster.forEach((wp, k) => {
          wp.x = mean + (k - (cluster.length - 1) / 2) * minSep;
        });
      }
      i = j + 1;
    }
  }
}

/** Fan-in at which a node's incoming edges merge into a shared trunk. Two lines meeting
 *  are just two lines; three or more converging is a structure worth drawing as one. */
const BUNDLE_MIN_FANIN = 3;

/**
 * Edges converging on the same node meet at one point a short way above it and share the
 * last stretch, the way transit lines share a trunk before a terminus.
 *
 * This is drawing what the graph already says. A node with six parents is a node where
 * six things come together, and six separate lines arriving at six separate ports on its
 * rim spend the most crowded part of the picture — the approach — restating the same fact
 * six times. One line arriving says it once, and says it more loudly.
 *
 * Only the approach is shared. Each edge keeps its own route up to the confluence, so
 * which parents a node has is still legible; what is given up is being able to trace an
 * individual edge through the last `stem` pixels, where every candidate ends at the same
 * place anyway.
 */
function bundleConvergingEdges(
  edges: LayoutEdge[],
  positions: Record<string, { x: number; y: number }>,
  vSpacing: number,
): void {
  const stem = Math.min(vSpacing * 0.34, 48);
  const byTarget = new Map<string, LayoutEdge[]>();
  for (const e of edges) {
    const group = byTarget.get(e.to);
    if (group) group.push(e);
    else byTarget.set(e.to, [e]);
  }

  for (const [id, group] of byTarget) {
    if (group.length < BUNDLE_MIN_FANIN) continue;
    const target = positions[id];
    if (!target) continue;
    const y = target.y - stem;
    for (const e of group) {
      // Needs headroom: an edge from the row immediately above would otherwise have its
      // confluence sitting on top of its own source.
      if (y - e.fromPos.y < stem) continue;
      e.waypoints.push({ x: target.x, y, trunk: true });
      e.waypoints.sort((a, b) => a.y - b.y);
    }
  }
}

/**
 * Build edges for all parent→child relations. Edges spanning more than one
 * layer get one waypoint per intermediate layer, nudged sideways away from
 * any node in that layer (quadratic falloff within `clearance`).
 */
export function routeEdgesWithRepulsion(
  graph: Graph,
  positions: Record<string, { x: number; y: number }>,
  opts: RoutingOpts
): LayoutEdge[] {
  const { hSpacing, vSpacing, nodeRadius, paddingTop } = opts;

  const nodesByDepth: Record<number, { id: string; x: number }[]> = {};
  for (const node of Object.values(graph.nodes)) {
    if (!positions[node.id]) continue;
    if (!nodesByDepth[node.depth]) nodesByDepth[node.depth] = [];
    nodesByDepth[node.depth].push({ id: node.id, x: positions[node.id].x });
  }

  const clearance = nodeRadius * 2.5 + hSpacing * 0.15;
  const edges: LayoutEdge[] = [];

  for (const node of Object.values(graph.nodes)) {
    for (const pid of node.parents) {
      if (!graph.nodes[pid] || !positions[pid] || !positions[node.id]) continue;

      const fromPos = positions[pid];
      const toPos = positions[node.id];
      const fromDepth = graph.nodes[pid].depth;
      const toDepth = node.depth;
      const depthSpan = toDepth - fromDepth;

      const waypoints: { x: number; y: number }[] = [];
      if (depthSpan > 1) {
        for (let d = fromDepth + 1; d < toDepth; d++) {
          const t = (d - fromDepth) / depthSpan;
          const naturalX = fromPos.x + (toPos.x - fromPos.x) * t;
          const wpY = paddingTop + d * vSpacing;

          const layerNodes = nodesByDepth[d] || [];
          let totalForce = 0;
          for (const ln of layerNodes) {
            if (ln.id === pid || ln.id === node.id) continue;
            const dx = naturalX - ln.x;
            const dist = Math.abs(dx);
            if (dist < clearance) {
              const strength = ((clearance - dist) / clearance) ** 2;
              // Push away from node; stronger when closer
              totalForce += Math.sign(dx || 1) * strength * clearance * 0.8;
            }
          }

          waypoints.push({ x: naturalX + totalForce, y: wpY });
        }
      }

      edges.push({ from: pid, to: node.id, fromPos, toPos, waypoints });
    }
  }

  // Bundle before spreading: the track-separation pass reads the waypoints this adds
  // (and deliberately skips them).
  bundleConvergingEdges(edges, positions, vSpacing);
  spreadWaypoints(edges);
  return edges;
}
