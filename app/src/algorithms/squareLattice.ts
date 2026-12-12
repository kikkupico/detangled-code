import type { Graph } from "../types";
import type { LayoutResult } from "../layoutDAG";
import type { LayoutAlgorithm } from "./types";
import { streamsAlgorithm } from "./streams";
import { splitIntoComponents, packLayouts } from "./components";
import { computeComponentGap } from "./adaptive";

export interface SquareLatticeOpts {
  spacing: number;
}

export const SQUARE_LATTICE_DEFAULTS: SquareLatticeOpts = { spacing: 90 };

/**
 * Shifts each row (nodes sharing an exact y) bodily so its CENTRE lands on a
 * shared half-multiple of `spacing` — the same grid every other row snaps
 * to. Streams' barycenter-driven placement already spaces items `spacing`
 * apart *within* a row; what it doesn't do is keep every row's items in
 * phase with each other; each row centers independently, so rows of
 * different width drift out of phase (nodes land at different fractions of
 * `spacing`), and the rotated result reads as an uneven rhombus instead of a
 * clean diamond. The shift is small (at most spacing/4) and uniform per row,
 * so it doesn't disturb the barycenter ordering/alignment that keeps
 * parent-child edges roughly straight — it only nudges each row's anchor
 * point onto the grid.
 *
 * Snapping the row's CENTRE, rather than its leftmost item, is what keeps a
 * symmetric graph symmetric. Streams centres every row of a mirror-symmetric
 * graph on one axis, so a row of k items has its leftmost at c - (k-1)/2
 * spacings: the leftmost item's phase depends on the row's PARITY, and
 * rounding it to the grid therefore moves odd and even rows in opposite
 * directions. The two classes end up half a spacing apart and the figure's
 * mirror axis splits in two — on the climate graph, the spine running
 * framing → facts → conclusion stopped passing through the middle of the row
 * of myths it is meant to bisect. A row's centre carries no such parity, so
 * every row of a symmetric graph gets the same shift and the symmetry
 * survives exactly.
 *
 * The cost is that even-count rows now land halfway between grid lines
 * rather than on them — unavoidable, since a row of 2 centred on a grid
 * point has its items at half-grid by construction, and only one of
 * "centred" and "on-grid" can be kept. Measured over the showcase graphs and
 * 60 random DAGs, edge crossings are unchanged and mean edge drift moves by
 * 0.006 spacings per graph, so the diamond this exists to protect is intact.
 *
 * Waypoints are shifted by the row they are NEAREST to, not by the row whose y they
 * match exactly. Most sit on an exact row y — a multi-depth edge gets one per
 * intermediate row — but a bundle's confluence point (routing.ts) deliberately sits
 * between rows, a short way above the node its edges converge on. Keyed on an exact
 * match, that point alone would go unshifted while the node beneath it moved, and the
 * trunk would arrive a few pixels to one side of the node it is supposed to land on.
 */
function snapRowsToGrid(result: LayoutResult, spacing: number): LayoutResult {
  const minXByY = new Map<number, number>();
  const maxXByY = new Map<number, number>();
  for (const n of result.layoutNodes) {
    const y = Math.round(n.y);
    minXByY.set(y, Math.min(minXByY.get(y) ?? Infinity, n.x));
    maxXByY.set(y, Math.max(maxXByY.get(y) ?? -Infinity, n.x));
  }
  const half = spacing / 2;
  const deltaByY = new Map<number, number>();
  for (const [y, minX] of minXByY) {
    const centre = (minX + maxXByY.get(y)!) / 2;
    deltaByY.set(y, Math.round(centre / half) * half - centre);
  }
  const rows = [...deltaByY.keys()].sort((a, b) => a - b);
  const shiftX = (x: number, y: number) => {
    let best = 0;
    let bestDist = Infinity;
    for (const row of rows) {
      const dist = Math.abs(row - y);
      if (dist < bestDist) { bestDist = dist; best = deltaByY.get(row)!; }
    }
    return x + best;
  };

  return {
    ...result,
    layoutNodes: result.layoutNodes.map((n) => ({ ...n, x: shiftX(n.x, n.y) })),
    edges: result.edges.map((e) => ({
      ...e,
      fromPos: { x: shiftX(e.fromPos.x, e.fromPos.y), y: e.fromPos.y },
      toPos: { x: shiftX(e.toPos.x, e.toPos.y), y: e.toPos.y },
      // Spread, not rebuilt: a waypoint carries more than a position (LayoutWaypoint.trunk).
      waypoints: e.waypoints.map((wp) => ({ ...wp, x: shiftX(wp.x, wp.y) })),
    })),
  };
}

/**
 * Reflects the whole layout about its own vertical centre line, so every level reads
 * right to left instead of left to right.
 *
 * It exists because of the rotation below. Pre-rotation the layout is an ordinary
 * top-down DAG: depth runs down the page, and a level's nodes spread across it in
 * reading order. Rotating -45deg sends depth off to the DOWN-RIGHT and leaves each level
 * spread along the perpendicular, which runs from the lower left up to the upper right.
 * So the first node of a level used to sit at the BOTTOM of its diagonal and the last at
 * the top — a level read upwards, against the direction everything else on the screen is
 * read in. Mirrored, the level's first node is at the top of the diagonal and reading it
 * goes down and to the left, with the flow of the graph rather than against it.
 *
 * A reflection is an isometry, so this is genuinely free: every distance, every
 * alignment, and every edge crossing is exactly what it was. It changes which side of
 * the picture things are on and nothing else.
 *
 * Applied BEFORE the grid snap, not after — the snap is what puts each row's centre back
 * on a shared half-spacing, and a mirror after it could land those centres between grid
 * lines again if the axis itself were off-grid.
 *
 * The axis is the CONTENT's own bounding centre, taken over the edge geometry as well as
 * the nodes, rather than `width / 2`. The layout is not guaranteed to span exactly
 * [0, width] — packing offsets components and the snap moves rows by up to a quarter
 * spacing — and reflecting about the wrong axis would slide the whole picture sideways
 * inside its own box, leaving `gridLines`' extents and the rotation's `cx` describing a
 * place the content no longer is. Reflecting about the content's own centre leaves the
 * bounding box exactly where it was, so every number derived from it still holds.
 */
function mirrorX(result: LayoutResult): LayoutResult {
  let min = Infinity;
  let max = -Infinity;
  const see = (x: number) => { if (x < min) min = x; if (x > max) max = x; };
  for (const n of result.layoutNodes) see(n.x);
  for (const e of result.edges) {
    see(e.fromPos.x);
    see(e.toPos.x);
    for (const wp of e.waypoints) see(wp.x);
  }
  if (min > max) return result; // nothing placed
  const axis = min + max;
  const flip = (x: number) => axis - x;

  return {
    ...result,
    layoutNodes: result.layoutNodes.map((n) => ({ ...n, x: flip(n.x) })),
    edges: result.edges.map((e) => ({
      ...e,
      fromPos: { ...e.fromPos, x: flip(e.fromPos.x) },
      toPos: { ...e.toPos, x: flip(e.toPos.x) },
      // Spread, not rebuilt: a waypoint carries more than a position (LayoutWaypoint.trunk).
      waypoints: e.waypoints.map((wp) => ({ ...wp, x: flip(wp.x) })),
    })),
  };
}

const LATTICE_ANGLE = -45;

/** Rotates (x, y) by angleDeg around (cx, cy), matching SVG's rotate(angle, cx, cy). */
function rotatePoint(x: number, y: number, cx: number, cy: number, angleDeg: number) {
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = x - cx;
  const dy = y - cy;
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
}

/**
 * Production "lattice" layout: the tight/streams layout (uniform spacing)
 * rotated -45deg, baked directly into `layoutNodes` so every consumer that
 * treats a LayoutResult's node coordinates as final (hit-testing, pan/zoom,
 * tour camera-follow, group pills, connect handles) needs no rotation
 * awareness, and node labels — plain `<text x={n.x}>` with no parent
 * transform anywhere in GraphView — stay upright for free.
 *
 * Edges are the one thing that can't be baked the same way: their ports and
 * y-monotone splines (edgeRender.ts) assume roughly-vertical flow, which
 * only holds PRE-rotation. So `edges` (and the decorative `gridLines`) stay
 * in that pre-rotation frame, and `rotate` carries the transform renderers
 * must wrap them in to line up with the baked node positions.
 *
 * Multi-component graphs are packed BEFORE rotating (once, globally) rather
 * than rotating each component and packing after — rotation doesn't commute
 * with a flat per-component x-offset, so packing first and rotating the
 * whole canvas once keeps `edges`' single `rotate` transform valid for every
 * component. Callers must call `layout()` on the whole graph directly
 * (`packsOwnComponents: true`), not through the usual per-component
 * splitIntoComponents + packLayouts wrapper.
 */
export const latticeAlgorithm: LayoutAlgorithm<SquareLatticeOpts> = {
  name: "lattice",
  defaults: SQUARE_LATTICE_DEFAULTS,
  schema: {
    spacing: { kind: "number", min: 40, max: 160, step: 10, label: "Spacing" },
  },
  packsOwnComponents: true,
  layout(graph: Graph, opts: SquareLatticeOpts): LayoutResult {
    const components = splitIntoComponents(graph);
    const componentGap = computeComponentGap(graph);
    const subLayouts = components.map((c) =>
      streamsAlgorithm.layout(c, { laneGap: opts.spacing, inLaneGap: opts.spacing, sortMode: "orderThenBarycenter" })
    );
    const packed = snapRowsToGrid(mirrorX(packLayouts(subLayouts, componentGap)), opts.spacing);

    const cx = packed.width / 2;
    const cy = packed.height / 2;
    const margin = 60;

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const rotatedNodes = packed.layoutNodes.map((n) => {
      const p = rotatePoint(n.x, n.y, cx, cy, LATTICE_ANGLE);
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
      return { ...n, x: p.x, y: p.y };
    });
    // Nothing to place has no extent either, and infinities would come out as NaN.
    if (rotatedNodes.length === 0) minX = maxX = minY = maxY = 0;
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    const width = Math.max(360, maxX - minX + margin * 2);
    const height = Math.max(360, maxY - minY + margin * 2);

    // Shift the rotated nodes into the usual positive, origin-at-top-left
    // coordinate space every other algorithm returns. `edges`/`gridLines`
    // stay in the pre-rotation `packed` space — the transform's translate
    // component carries this same shift so they still land on the (shifted)
    // rotated nodes once rendered through it.
    const shiftX = width / 2 - midX;
    const shiftY = height / 2 - midY;
    for (const n of rotatedNodes) { n.x += shiftX; n.y += shiftY; }

    // Grid lines through every distinct row/column actually occupied by a
    // node in the pre-rotation layout, so every node lands exactly on an
    // intersection once rotated.
    const pad = Math.max(width, height) / 2 + 40;
    const xs = new Set(packed.layoutNodes.map((n) => Math.round(n.x)));
    const ys = new Set(packed.layoutNodes.map((n) => Math.round(n.y)));
    const gridLines = {
      verticals: [...xs].sort((a, b) => a - b),
      horizontals: [...ys].sort((a, b) => a - b),
      yStart: -pad,
      yEnd: packed.height + pad,
      xStart: -pad,
      xEnd: packed.width + pad,
    };

    return {
      layoutNodes: rotatedNodes,
      edges: packed.edges,
      width,
      height,
      rotate: {
        transform: `translate(${shiftX} ${shiftY}) rotate(${LATTICE_ANGLE} ${cx} ${cy})`,
        deg: LATTICE_ANGLE,
        cx, cy, dx: shiftX, dy: shiftY,
      },
      gridLines,
    };
  },
};
