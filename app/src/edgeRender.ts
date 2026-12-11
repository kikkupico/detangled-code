import type { LayoutEdge } from "./layoutDAG";

/**
 * Shared edge rendering for graph views: every edge is a straight, tapered ribbon from
 * rim to rim (renderWashEdges), weighted by how much of the graph flows through it
 * (edgeTraffic).
 */

export interface EdgeAnchor {
  /** Point on the node circle where the edge attaches. */
  x: number;
  y: number;
  /** Outward unit direction (from node center through the anchor). */
  ux: number;
  uy: number;
}

export interface RenderedEdge {
  /** The edge's CENTRELINE. Pulses ride it, the hit target is a fat stroke of it, and a
   *  typed edge's dash is drawn along it. Kept even when the visible ink is `ribbon`,
   *  because none of those three can be derived from a closed outline. */
  d: string;
  /** Closed outline of the tapered ribbon that IS the edge, when the renderer draws one.
   *  Filled, not stroked — the width lives in the geometry. */
  ribbon?: string;
  from: EdgeAnchor;
  to: EdgeAnchor;
  /** 0..1 — how much of the graph's root-to-leaf traffic runs down this edge. Renderers
   *  use it for stroke width and paint order (see edgeTraffic). */
  weight: number;
}

/**
 * How much of the graph flows down each edge: root-to-leaf paths through it, normalized
 * to 0..1 on a log scale.
 *
 * This is a road atlas's oldest trick. An atlas does not draw every road the same width —
 * a motorway carrying a region's through-traffic is heavier than the lane serving one
 * farm, and that single convention is most of what makes a map readable at a glance. The
 * graph equivalent is how many complete routes through the material pass along an edge:
 * roots that reach the parent, times leaves reachable from the child. The spine of an
 * argument comes out heavy and a side remark comes out thin, so the eye is told where the
 * main line runs without anything having to be annotated.
 *
 * Counts are exponential in a dense DAG, hence the log. Derived from the edge list alone,
 * so it needs no graph beyond what a renderer already has.
 */
export function edgeTraffic(edges: LayoutEdge[]): number[] {
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  const ids = new Set<string>();
  for (const e of edges) {
    ids.add(e.from);
    ids.add(e.to);
    (children.get(e.from) ?? children.set(e.from, []).get(e.from)!).push(e.to);
    (parents.get(e.to) ?? parents.set(e.to, []).get(e.to)!).push(e.from);
  }

  // Kahn order. A cycle (shouldn't happen in a DAG, but nothing here should hang on one)
  // leaves its members out of `order`, and they keep their initial count of 1.
  const indeg = new Map([...ids].map((id) => [id, parents.get(id)?.length ?? 0]));
  const order: string[] = [...ids].filter((id) => indeg.get(id) === 0);
  for (let i = 0; i < order.length; i++) {
    for (const c of children.get(order[i]) ?? []) {
      indeg.set(c, indeg.get(c)! - 1);
      if (indeg.get(c) === 0) order.push(c);
    }
  }

  const up = new Map([...ids].map((id) => [id, 1]));
  for (const id of order) {
    const ps = parents.get(id);
    if (ps && ps.length > 0) up.set(id, ps.reduce((t, p) => t + (up.get(p) ?? 1), 0));
  }
  const down = new Map([...ids].map((id) => [id, 1]));
  for (let i = order.length - 1; i >= 0; i--) {
    const cs = children.get(order[i]);
    if (cs && cs.length > 0) down.set(order[i], cs.reduce((t, c) => t + (down.get(c) ?? 1), 0));
  }

  const logs = edges.map((e) => Math.log(Math.max(1, (up.get(e.from) ?? 1) * (down.get(e.to) ?? 1)) + 1));
  if (logs.length === 0) return [];
  // The real range, not a clamped one: the quietest edge in THIS graph is what 0 means and
  // the busiest is what 1 means. Folding a constant into either end would stop the
  // quietest road ever reaching the thin end of the scale. A graph whose edges all carry
  // the same traffic gets a uniform middling width, which is the honest answer for it.
  let hi = -Infinity;
  let lo = Infinity;
  for (const v of logs) { if (v > hi) hi = v; if (v < lo) lo = v; }
  return logs.map((v) => (hi - lo < 1e-9 ? 0.5 : (v - lo) / (hi - lo)));
}

/**
 * Width of the wash at the parent's rim, and what is left of it at the child's — in
 * LAYOUT UNITS, next to a node radius of 20.
 *
 *  - 3 layout units wide at the source
 *  - tapers to 1.5 layout units (0.5) at the target
 *  - 0.36 fill opacity in normal state, 0.06 dimmed, 0.85 selected
 *  - no casing, no arrowhead
 *
 * Both widths are in the graph's own coordinate space — they are NOT screen pixels, they
 * are LAYOUT UNITS, next to a node radius of 20.
 *
 * Layout units, not screen pixels, is the whole trick. The width then scales with
 * everything around it, so no renderer has to rebuild an edge when the camera moves, and
 * the map's edges converge on the graph view's as you fly in rather than crossing over at
 * some arbitrary zoom.
 */
const WASH_WIDTH = 3;
const WASH_END = 0.5;

/**
 * The shipped edge: a straight, translucent, tapered ribbon from rim to rim.
 *
 * There is no routing here at all, and that is the point rather than an omission. Every
 * curve, waypoint and bundle a router adds exists to get an edge AROUND something —
 * and once an edge is allowed to pass under a node (the node is opaque and painted after,
 * so it reads as a tunnel the way a crossing reads as an overpass) there is nothing left
 * for that work to do. What is left is the shortest honest statement that two things are
 * connected.
 *
 * Two consequences worth knowing:
 *
 *  - It is drawn translucent and WITHOUT a casing, so where edges overlap the ink
 *    accumulates and a crowded region reads as darker. Density is not encoded, it is
 *    simply what happens when ink lands twice. The price is that a crossing has no over
 *    and under any more, so one edge cannot be traced through a tangle by eye — which is
 *    what the selection highlight is for.
 *  - The taper runs wide at the parent and narrow at the child, so it states direction
 *    along its whole length rather than at an arrowhead, and it keeps ink off the child's
 *    rim, which is the more crowded of the two ends.
 *
 * `weight` is still filled in. Nothing draws with it now, but it is what `edgeOrder`
 * sorts by and it costs one pass to keep.
 */
export function renderWashEdges(edges: LayoutEdge[], nodeRadius = 20): RenderedEdge[] {
  const traffic = edgeTraffic(edges);
  const half = WASH_WIDTH / 2;

  return edges.map((e, i) => {
    const dx = e.toPos.x - e.fromPos.x;
    const dy = e.toPos.y - e.fromPos.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const from = { x: e.fromPos.x + ux * nodeRadius, y: e.fromPos.y + uy * nodeRadius, ux, uy };
    const to = { x: e.toPos.x - ux * nodeRadius, y: e.toPos.y - uy * nodeRadius, ux: -ux, uy: -uy };

    // A straight centreline makes the ribbon a plain trapezium — four corners, no
    // sampling, and no curve to approximate.
    const nx = -uy;
    const ny = ux;
    const h1 = half * WASH_END;
    const pt = (x: number, y: number) => `${x.toFixed(2)} ${y.toFixed(2)}`;
    const ribbon =
      `M ${pt(from.x + nx * half, from.y + ny * half)}` +
      ` L ${pt(to.x + nx * h1, to.y + ny * h1)}` +
      ` L ${pt(to.x - nx * h1, to.y - ny * h1)}` +
      ` L ${pt(from.x - nx * half, from.y - ny * half)} Z`;

    return { d: `M ${from.x} ${from.y} L ${to.x} ${to.y}`, ribbon, from, to, weight: traffic[i] };
  });
}
