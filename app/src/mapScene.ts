// What the map shows for one position of the camera: which graphs are on screen and in
// which tier, where their names go, what part of the world is worth drawing, and what is
// under a point. Pure apart from the details, which graphDetail.ts keeps.
import { getDetail } from "./graphDetail";
import type { MapSelection } from "./MapDetails";
import {
  emojiPxFor, fitOf, GRID_BASE, GRID_TARGET_PX, GROUPS_FROM_PX, GROUPS_TO_PX, labelWidth,
  NODES_FROM_PX, NODES_TO_PX, overlaps, pointInBlob, pointInPath, ramp, titleFor,
  type Box, type Frame, type PlacedEntry, type TitlePlacement, type Transform,
} from "./mapGeometry";
import type { MapEntry } from "./mapData";
import { buildMemberOf } from "./viewGraph";

interface Size { w: number; h: number }

/** Everything the camera decides about each graph this frame: which tier it's in, and
 *  whether it's on screen at all. Off-screen graphs are dropped entirely — at the zoom
 *  where nodes are drawn, that's the difference between rendering one graph's interior
 *  and every graph's. */
export function visibleFrames(
  placed: PlacedEntry[], transform: Transform, viewport: Size,
  matches: (entry: MapEntry) => boolean, lite: boolean,
): Frame[] {
  // How far off screen a graph is still drawn. The margin is there so a graph slides in
  // already painted instead of popping in at the edge; on the cheap tier it shrinks,
  // because the graphs it buys are — by definition — ones the reader cannot see, and at
  // node zoom each of them is a full interior being drawn for nobody.
  const margin = lite ? 60 : 200;
  const out: Frame[] = [];
  for (const p of placed) {
    const screenSize = p.size * transform.scale;
    const sx = transform.x + p.x * transform.scale;
    const sy = transform.y + p.y * transform.scale;
    const half = screenSize / 2;
    if (sx + half < -margin || sx - half > viewport.w + margin) continue;
    if (sy + half < -margin || sy - half > viewport.h + margin) continue;
    const detail = getDetail(p.entry.id);
    const fit = fitOf(p.size, detail);
    // Before the detail arrives, the cached shape's own span stands in — it is measured
    // over the same layout of the same nodes (mapData.ts), so the prefetch gate below
    // and the reveals above are reading one number, not two that could disagree at the
    // moment detail lands.
    const emojiPx = emojiPxFor(screenSize, fit.span || p.entry.span);
    out.push({
      ...p,
      detail,
      screenSize,
      groupAlpha: detail ? ramp(emojiPx, GROUPS_FROM_PX, GROUPS_TO_PX) : 0,
      nodeAlpha: detail ? ramp(emojiPx, NODES_FROM_PX, NODES_TO_PX) : 0,
      ...fit,
      emojiPx,
      dimmed: !matches(p.entry),
    });
  }
  return out;
}

/** Graph names are thinned against each other the way a map thins its place names:
 *  the biggest region on screen claims its patch first, and a name that would print on
 *  top of one already placed is dropped rather than overlapped. Zooming in spreads the
 *  blobs apart and the dropped names come back on their own. */
export function placeTitles(
  frames: Frame[], transform: Transform, viewport: Size, insetLeft: number,
): Map<string, TitlePlacement> {
  const out = new Map<string, TitlePlacement>();
  const taken: Box[] = [];
  for (const f of [...frames].sort((a, b) => b.screenSize - a.screenSize)) {
    if (f.dimmed) continue;
    const t = titleFor(f, transform, viewport, insetLeft);
    if (!t) continue;
    const w = labelWidth(t.text, t.fontSize) / 2;
    const box = { x0: t.x - w, y0: t.y - t.fontSize * 0.7, x1: t.x + w, y1: t.y + t.fontSize * 0.7 };
    if (taken.some((b) => overlaps(b, box))) continue;
    taken.push(box);
    out.set(f.entry.id, t);
  }
  return out;
}

/** What part of the world is worth drawing, in world coordinates — and, crucially,
 *  SNAPPED, so it holds still while the camera moves inside it.
 *
 *  Culling whole graphs (see visibleFrames) stops being enough the moment the reader is
 *  inside one. At reading zoom a 300-node graph puts every one of its nodes, labels and
 *  edges in the document while about one in twenty is on screen; the rest are painted,
 *  composited and reconciled for nobody. But a cull rectangle read straight off the
 *  camera changes on every frame of a pan, which would undo the memos that make panning
 *  cheap in the first place.
 *
 *  So it is quantised to a grid of quarter-screens and padded by one cell. The rectangle
 *  is then the same object-by-value for a quarter screen of travel — the memos hit, and
 *  when it does change, the padding means what comes into view was already drawn. The
 *  cost of the padding is that roughly twice the viewport is kept live in each axis;
 *  that is still an order of magnitude less than everything. */
export function cullRectFor(transform: Transform, viewport: Size): Box | null {
  const s = transform.scale;
  if (!(s > 0) || viewport.w === 0) return null;
  const cell = Math.max(1, viewport.w / s / 4);
  const lo = (v: number) => Math.floor(v / cell) * cell - cell;
  const hi = (v: number) => Math.ceil(v / cell) * cell + cell;
  return {
    x0: lo(-transform.x / s),
    y0: lo(-transform.y / s),
    x1: hi((viewport.w - transform.x) / s),
    y1: hi((viewport.h - transform.y) / s),
  };
}

/** The titles' boxes again, moved into the pan-free space the group labels are laid out in
 *  and snapped to a coarse grid.
 *
 *  A group name must not print on top of its graph's name, which is why MapLabels seeds
 *  its collision list with this. But it is a SEED — it decides ties, not content — and
 *  feeding it an exact pixel position would undo the memo it is passed to: at overview
 *  altitude a graph name is pan-free (it floats above its blob), but once the reader is
 *  inside a graph the name pins itself to the viewport, so its pan-free position slides
 *  by exactly as much as the drag. Rounding to a grid coarser than the jitter means the
 *  seed holds still through a drag, and the region names below it are laid out once
 *  instead of once a frame. The cost of the rounding is nothing: a label that was going
 *  to clear the title by 8px may now clear it by 12. */
export function titleSeedsFor(titles: Map<string, TitlePlacement>, panX: number, panY: number): Map<string, Box> {
  const SNAP = 16;
  const snap = (v: number) => Math.round(v / SNAP) * SNAP;
  const out = new Map<string, Box>();
  for (const [id, t] of titles) {
    const w = labelWidth(t.text, t.fontSize) / 2;
    const h = t.fontSize * 0.7;
    out.set(id, {
      x0: snap(t.x - panX - w), y0: snap(t.y - panY - h),
      x1: snap(t.x - panX + w), y1: snap(t.y - panY + h),
    });
  }
  return out;
}

/** Power-of-two grid stepping: the world pitch doubles or halves so the drawn pitch
 *  stays near GRID_TARGET_PX at any zoom. */
export function gridPitch(scale: number): number {
  const ideal = GRID_TARGET_PX / (GRID_BASE * scale);
  const k = Math.pow(2, Math.round(Math.log2(ideal > 0 ? ideal : 1)));
  const px = GRID_BASE * k * scale;
  return Number.isFinite(px) && px > 1 ? px : GRID_TARGET_PX;
}

/** Whatever the reader is currently pointing at, resolved to the DEEPEST thing that is
 *  actually drawn there: a node if nodes are showing and one is under the cursor, else
 *  a group if groups are showing, else the graph. Each level is only considered once the
 *  camera has actually revealed it, so a click at overview altitude still selects the
 *  whole graph even though the node geometry exists in memory. */
export function placeAt(
  sx: number, sy: number, transform: Transform, frames: Frame[], titles: Map<string, TitlePlacement>,
): MapSelection | null {
  // A graph's name stands for the graph. At overview altitude it floats above its
  // blob, out over open ground, so without this a click on the name fell through to
  // the ground and zoomed out instead of in. Tested first because it is drawn on top.
  // The box is the one the names are laid out with, padded a little for a finger.
  for (const [entryId, tp] of titles) {
    if (tp.opacity < 0.5) continue;
    const w = labelWidth(tp.text, tp.fontSize) / 2 + 4;
    const h = tp.fontSize * 0.7 + 4;
    if (Math.abs(sx - tp.x) <= w && Math.abs(sy - tp.y) <= h) return { entryId, nodeId: null };
  }

  const worldX = (sx - transform.x) / transform.scale;
  const worldY = (sy - transform.y) / transform.scale;

  // Against the shape, not the square around it. A blob's bounding box is a great deal
  // larger than the blob — most of the clear ground between two graphs falls inside
  // one — so testing the box put an invisible halo around every graph that both picked
  // it up from empty ground and swallowed the click-outside that ascends the hierarchy.
  // Nearest centre still breaks a tie, for the overlap two big neighbours can have.
  let hit: Frame | null = null;
  let best = Infinity;
  for (const f of frames) {
    if (f.dimmed) continue;
    if (!pointInBlob(f, worldX, worldY)) continue;
    const d = Math.hypot(f.x - worldX, f.y - worldY);
    if (d < best) { best = d; hit = f; }
  }
  if (!hit) return null;
  const { detail, fit, dcx, dcy } = hit;
  if (!detail || fit === 0) return { entryId: hit.entry.id, nodeId: null };

  // Into the graph's own layout units, where the detail geometry lives.
  const lx = (worldX - hit.x) / fit + dcx;
  const ly = (worldY - hit.y) / fit + dcy;

  if (hit.nodeAlpha > 0.001) {
    // A generous radius: the disc is the target, but a near miss reads as a miss-click
    // rather than as a deliberate pick of the region behind it.
    const reach = detail.nodeRadius * 1.6;
    let nodeHit: string | null = null;
    let nodeBest = Infinity;
    for (const n of detail.nodes) {
      const d = Math.hypot(n.x - lx, n.y - ly);
      if (d < reach && d < nodeBest) { nodeBest = d; nodeHit = n.id; }
    }
    if (nodeHit) return { entryId: hit.entry.id, nodeId: nodeHit };
  }

  if (hit.groupAlpha > 0.001) {
    // Smallest containing group wins — a nested region is the more specific answer.
    let groupHit: string | null = null;
    let groupBest = Infinity;
    for (const g of detail.groups) {
      if (g.size >= groupBest) continue;
      if (!pointInPath(g.path, lx, ly)) continue;
      groupBest = g.size;
      groupHit = g.id;
    }
    if (groupHit) return { entryId: hit.entry.id, nodeId: groupHit };
  }

  return { entryId: hit.entry.id, nodeId: null };
}

/** What a click selects, given what is selected already and what it landed on. With a whole
 *  graph selected, or nothing, that is what it landed on. With a node or a region selected,
 *  another node still is; a click anywhere else goes up to what contains the selection.
 *  Null is open ground with nothing further up to go to. */
export function clickTarget(selection: MapSelection | null, hit: MapSelection | null): MapSelection | null {
  if (!selection || selection.nodeId === null) return hit;
  if (hit && hit.entryId === selection.entryId && hit.nodeId === selection.nodeId) return hit;

  const onNode = hit?.nodeId && getDetail(hit.entryId)?.nodes.some((n) => n.id === hit.nodeId);
  if (onNode) return hit;

  const { entryId, nodeId } = selection;
  const detail = getDetail(entryId);
  if (!detail) return hit;
  const container = buildMemberOf(detail.graph).get(nodeId);
  if (detail.nodes.some((n) => n.id === nodeId)) {
    return { entryId, nodeId: (detail.graph.nodes[nodeId]?.group ?? container) || null };
  }
  if (detail.groups.some((g) => g.id === nodeId)) return { entryId, nodeId: container || null };
  return hit;
}
