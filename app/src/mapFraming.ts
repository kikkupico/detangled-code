// Where the camera has to stand to frame something: the whole library, a few graphs, or
// one place inside one. Pure: what is worth framing, and when, is MapView's to decide.
import type { GraphDetail } from "./detailLayout";
import {
  clamp, fitOf, GROUPS_FROM_PX, MAX_SCALE, MIN_SCALE, OPEN_MAX_FOOTPRINT, scaleForEmojiPx,
  type Box, type PlacedEntry, type Transform,
} from "./mapGeometry";

/** The part of the map the reader can see: past the panel (`l` px of it), above the sheet. */
export interface Pane { l: number; w: number; h: number }

function centredOn(wx: number, wy: number, scale: number, pane: Pane): Transform {
  return { scale, x: pane.l + pane.w / 2 - wx * scale, y: pane.h / 2 - wy * scale };
}

/** Half a footprint each way: x/y are blob CENTRES, so the content box ends at the far edge
 *  of the last one, not a whole footprint past it. */
function boxAround(placed: PlacedEntry[]): Box {
  return {
    x0: Math.min(...placed.map((p) => p.x - p.size / 2)),
    y0: Math.min(...placed.map((p) => p.y - p.size / 2)),
    x1: Math.max(...placed.map((p) => p.x + p.size / 2)),
    y1: Math.max(...placed.map((p) => p.y + p.size / 2)),
  };
}

/** The scale at which a box fills `share` of the pane. */
function scaleToFit(box: Box, pane: Pane, share: number): number {
  return Math.min(pane.w / Math.max(1, box.x1 - box.x0), pane.h / Math.max(1, box.y1 - box.y0)) * share;
}

/** The whole library at once, in a window of this size. */
export function wholeMapFit(placed: PlacedEntry[], width: number, height: number): Transform | null {
  if (placed.length === 0 || width === 0 || height === 0) return null;
  const pane = { l: 0, w: width, h: height };
  const box = boxAround(placed);
  // Floor at MIN_SCALE rather than trusting the fit: with the footprints the zoom
  // tiers need, a map with many graphs is genuinely larger than any viewport, and an
  // unclamped fit would ask for a scale the camera can't hold.
  //
  // The ceiling is the interesting one. Fitting a lone small graph to the window would
  // open the map already inside it, groups showing — so the ceiling is whatever keeps
  // EVERY graph short of its own group reveal. However few graphs you have, the map
  // opens on the library and you fly in from there.
  const biggest = placed.reduce((a, b) => (b.size > a.size ? b : a));
  const scale = clamp(
    scaleToFit(box, pane, 0.9),
    MIN_SCALE,
    Math.min(
      OPEN_MAX_FOOTPRINT / biggest.size,
      scaleForEmojiPx(GROUPS_FROM_PX * 0.9, biggest.size, biggest.entry.span),
    ),
  );
  // Centred on the middle of the pack, which lands the recent graph at screen centre.
  return centredOn((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, scale, pane);
}

/** Several graphs together. */
export function fitAround(targets: PlacedEntry[], pane: Pane): Transform {
  const box = boxAround(targets);
  const scale = clamp(scaleToFit(box, pane, 0.8), MIN_SCALE, MAX_SCALE);
  return centredOn((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, scale, pane);
}

/** Part of a graph's own space, in layout units: its rings, say. */
export function frameBox(p: PlacedEntry, detail: GraphDetail, box: Box, pane: Pane): Transform {
  const { fit, dcx, dcy } = fitOf(p.size, detail);
  const world = { x0: p.x + (box.x0 - dcx) * fit, y0: p.y + (box.y0 - dcy) * fit, x1: p.x + (box.x1 - dcx) * fit, y1: p.y + (box.y1 - dcy) * fit };
  return centredOn((world.x0 + world.x1) / 2, (world.y0 + world.y1) / 2, clamp(scaleToFit(world, pane, 0.8), MIN_SCALE, MAX_SCALE), pane);
}

/** One graph, filling the pane. */
export function frameGraph(p: PlacedEntry, pane: Pane): Transform {
  return centredOn(p.x, p.y, clamp(Math.min(pane.w, pane.h) * 0.85 / p.size, MIN_SCALE, MAX_SCALE), pane);
}

/** A node or a region inside a graph. Null when the graph draws no such thing. */
export function framePlace(
  p: PlacedEntry, detail: GraphDetail, nodeId: string, pane: Pane, currentScale: number,
): Transform | null {
  const { fit, span, dcx, dcy } = fitOf(p.size, detail);
  if (!(fit > 0)) return null;

  const node = detail.nodes.find((n) => n.id === nodeId);
  if (node) {
    // Centred at reading altitude, or at the reader's own if they are already closer.
    // Its edges are not fitted in: the node is what was asked for.
    const scale = clamp(Math.max(currentScale, scaleForEmojiPx(28, p.size, span)), MIN_SCALE, MAX_SCALE);
    return centredOn(p.x + (node.x - dcx) * fit, p.y + (node.y - dcy) * fit, scale, pane);
  }

  const group = detail.groups.find((g) => g.id === nodeId);
  if (!group) return null;
  const { x0, y0, x1, y1 } = group.bounds;
  const scale = clamp(
    scaleToFit({ x0: 0, y0: 0, x1: (x1 - x0) * fit, y1: (y1 - y0) * fit }, pane, 0.85), MIN_SCALE, MAX_SCALE,
  );
  return centredOn(p.x + (group.cx - dcx) * fit, p.y + (group.cy - dcy) * fit, scale, pane);
}
