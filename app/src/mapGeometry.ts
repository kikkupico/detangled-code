// The map's geometry and its level-of-detail budget: where a graph sits on the world
// surface, how big it is there, and which of its tiers the camera has earned the right to
// draw. Pulled out of MapView.tsx so the camera, the renderers and the view itself all
// read one definition of each number rather than three that could drift.
//
// Everything here is pure. Nothing reaches for the DOM except pointInPath, which needs a
// scratch canvas to answer a question the platform will not otherwise answer.
import type { GraphDetail } from "./detailLayout";
import type { MapEntry } from "./mapData";

/** The colour a graph's landmass is drawn in, and no region of its own ever is. */
export const LAND_TINT = "#4477dd";

/** What the graphs are called where they are listed: the drawer's section head, the search
 *  list's right-hand column and a blob's tooltip. */
export const LIBRARY_LABEL = import.meta.env.MODE === "site" ? "Showcase" : "From detangled";

// ---------------------------------------------------------------------------
// Camera and level-of-detail budget
//
// The map is a single continuous surface you fly into, so the world has to be big
// enough that a graph's own interior is legible before the camera runs out of zoom.
// A graph's world footprint (sizeFor) and the reveal thresholds below are one budget:
// a footprint's APPARENT size in CSS pixels (footprint * camera scale) is what decides
// which tier it draws at, which is exact here — unlike GraphView's lod.ts, which had to
// key on camera scale alone because a group's predicted span was up to 7x off its real
// footprint. Here the map assigns the footprint itself, so there is nothing to predict.
// ---------------------------------------------------------------------------

export const MIN_SCALE = 0.02;
export const MAX_SCALE = 8;

/** GraphView's node radius and its emoji's size as a multiple of it, in layout units.
 *  detailLayout.ts lays nodes out at exactly these, and MapBlob draws them at exactly
 *  these — so the emoji's size ON SCREEN is a number this file can compute, and every
 *  tier below is keyed on it. */
const NODE_RADIUS_UNITS = 20;
const EMOJI_SCALE = 1.2;

// The tiers, in apparent emoji pixels rather than in apparent footprint pixels.
//
// A footprint threshold answers "how much of the screen is this graph taking up", which
// is the wrong question: the same 900px of screen is a comfortable read for a 19-node
// graph and an unreadable mat of dots for a 200-node one. What actually decides whether
// a node is worth drawing is whether the glyph inside it has resolved into a picture,
// and that is a property of the node, not of the graph around it. Keying on it makes the
// reveal self-adjusting — a big graph waits longer for the same legibility — and it also
// guarantees the tier ORDER for every graph, which a mix of footprint and glyph
// thresholds does not: on a small graph, whose blob is barely wider than its own layout,
// a footprint-keyed group tier can fall on the far side of a glyph-keyed node tier and
// the interior arrives inside-out.
/** Where a graph's groups begin to fade in / are fully in: the altitude at which its
 *  nodes have become distinct specks — enough to read the shape of a region, nowhere
 *  near enough to read what's in one. */
export const GROUPS_FROM_PX = 5;
export const GROUPS_TO_PX = 8;
/** Where individual nodes do. 12px is about where an emoji stops being a smudge and
 *  starts being a picture; drawing nodes any earlier just adds texture. */
export const NODES_FROM_PX = 12;
export const NODES_TO_PX = 19;
/** Slightly ahead of the first reveal: detail is fetched and laid out just before it
 *  would be needed, so the reveal lands on geometry that's already there rather than
 *  popping in a beat later. The Google Maps trick of loading the next tier one step
 *  early. */
export const DETAIL_FROM_PX = 3.5;

/** Most of the screen (px) the opening view will give any one graph. The other half of
 *  "the map opens on the library": with many graphs the fit already handles it, but a
 *  library of one or two would otherwise open with a graph filling the window. */
export const OPEN_MAX_FOOTPRINT = 300;

/** The apparent size (px) of a node's emoji, for a graph whose footprint is `screenSize`
 *  px across and whose own layout spans `span` layout units. The one place the tier
 *  thresholds above are compared against, so the map can't end up with two subtly
 *  different notions of how big a node currently looks. */
export function emojiPxFor(screenSize: number, span: number): number {
  return span > 0 ? (NODE_RADIUS_UNITS * EMOJI_SCALE * screenSize) / span : 0;
}

/** The inverse: the camera scale at which a graph of footprint `size` and span `span`
 *  draws its emoji at `px`. Used wherever the camera has to be MOVED to a tier rather
 *  than merely asked which tier it's in. */
export function scaleForEmojiPx(px: number, size: number, span: number): number {
  return size > 0 ? (px * span) / (NODE_RADIUS_UNITS * EMOJI_SCALE * size) : MIN_SCALE;
}

/** 0 below `from`, 1 above `to`, smooth in between — used for every tier crossfade.
 *  A continuous ramp rather than a switch plus hysteresis: there is no threshold to
 *  oscillate across, so a wheel tick parked exactly on a boundary can't flicker. */
export function ramp(v: number, from: number, to: number): number {
  if (v <= from) return 0;
  if (v >= to) return 1;
  const t = (v - from) / (to - from);
  return t * t * (3 - 2 * t);
}

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Map labels are unboxed text with no room to wrap, so an over-long one is clipped
 *  rather than allowed to run across its neighbours. */
export function trim(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max - 1).trimEnd() + "…";
}

/** Rough rendered width of a label. Measuring for real would mean a text metrics pass
 *  per label per frame; this over-estimates slightly, which is the safe direction for
 *  the collision test it feeds. */
export function labelWidth(text: string, fontSize: number): number {
  return text.length * fontSize * 0.82;   // uppercase and letter-spaced, as graph and region names are
}

/** The same for a node's name, which is mixed case and set tight. */
export function nodeLabelWidth(text: string, fontSize: number): number {
  return text.length * fontSize * 0.65;
}

export interface Box { x0: number; y0: number; x1: number; y1: number }

// Point-in-path testing, so a click lands on the shape the reader can actually see
// rather than on the square it happens to sit in. A scratch 2D context is the only thing
// in the platform that will answer "is this point inside this path data" without the path
// being in the document; Path2D objects are memoized because a pointermove asks this of
// every blob and every group under the cursor.
let hitCtx: CanvasRenderingContext2D | null = null;
const pathCache = new Map<string, Path2D>();

export function pointInPath(d: string, x: number, y: number): boolean {
  if (!d) return false;
  if (hitCtx === null) {
    hitCtx = document.createElement("canvas").getContext("2d");
    if (hitCtx === null) return false;
  }
  let path = pathCache.get(d);
  if (!path) {
    path = new Path2D(d);
    // Bounded: group outlines are stable per graph, and a viewer change drops the
    // details that produced them anyway.
    if (pathCache.size > 500) pathCache.clear();
    pathCache.set(d, path);
  }
  return hitCtx.isPointInPath(path, x, y);
}

/** Box equality by value. The map rebuilds its per-frame geometry from scratch every
 *  frame, so the memos that keep panning cheap have to compare boxes rather than trust
 *  object identity. */
export function sameBox(a: Box | null, b: Box | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1;
}

export function overlaps(a: Box, b: Box): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

// A graph's footprint on the map is its own layout, one-to-one: the map's world space IS
// layout space, so camera scale 1 draws a node at exactly the size GraphView draws it.
//
// The alternative — and what this replaced — was a curve over nodeCount, capped so one
// huge graph couldn't swamp the map. That reads sensible and produces a visible bug: it
// squeezes each graph's layout into a footprint derived from something OTHER than that
// layout's size, so the layout-units-to-world factor comes out different for every graph,
// and a node is drawn at a different size in each. Measured across a real 15-graph
// library the factor ranged 0.38 to 2.13 — two graphs of 13 and 17 nodes sat side by side
// at the same zoom with one's nodes 2.3x the other's, because adaptive spacing had given
// one of them a layout nearly three times as wide.
//
// Holding it at 1 costs the capped curve: footprints now spread as far as spans do, so a
// big graph really is much bigger than a small one. That is the honest rendering — a
// graph laid out three times as wide IS three times as wide — and it buys two things
// beyond equal nodes. Every graph now crosses each zoom tier at the same camera scale,
// so a screenful reveals together the way a map's towns do rather than one graph showing
// its interior while its neighbour stays a blob; and a graph's density on the map is its
// real density, not a normalized one.
const WORLD_PER_LAYOUT_UNIT = 1;

/** A graph's footprint in world units, from the span of its own layout. Floored so a
 *  degenerate shape (an empty graph, a silhouette that found no loop) still gets a
 *  clickable blob instead of a zero-size one. */
/** The camera's rectangle, moved into one graph's own layout coordinates — the frame its
 *  nodes, groups and edge bounds are all expressed in. Null when there is nothing to cull
 *  against, or when the whole graph is inside the rectangle anyway, in which case the
 *  caller skips the filtering entirely rather than testing every element against a box it
 *  is guaranteed to be in. */
export function localView(view: Box | null, frame: Frame): Box | null {
  const { detail, fit, x, y, dcx, dcy } = frame;
  if (!view || !detail || !(fit > 0)) return null;
  const box: Box = {
    x0: (view.x0 - x) / fit + dcx,
    y0: (view.y0 - y) / fit + dcy,
    x1: (view.x1 - x) / fit + dcx,
    y1: (view.y1 - y) / fit + dcy,
  };
  const b = detail.bounds;
  if (box.x0 <= b.x0 && box.y0 <= b.y0 && box.x1 >= b.x1 && box.y1 >= b.y1) return null;
  return box;
}

/** A disc at (px, py) against the visible box. The radius is padded because a node is
 *  drawn a little larger than its own circle — the rim, and the emoji inside it. */
export function inView(box: Box, px: number, py: number, r: number): boolean {
  const pad = r * 1.5;
  return px + pad >= box.x0 && px - pad <= box.x1 && py + pad >= box.y0 && py - pad <= box.y1;
}

export function sizeFor(span: number): number {
  return Math.max(60, span * WORLD_PER_LAYOUT_UNIT);
}

/** Clear ground between two neighbouring graphs: a floor, so small graphs still read as
 *  separate places, plus a share of the graph's own footprint, so a big one isn't jammed
 *  against its neighbours. Each graph brings half of its own to the gap. */
const PACK_GAP_MIN = 90;
const PACK_GAP_SHARE = 0.18;
const gapFor = (size: number) => Math.max(PACK_GAP_MIN, size * PACK_GAP_SHARE);

export interface PlacedEntry {
  entry: MapEntry;
  x: number;
  y: number;
  size: number; // longest on-screen axis, world units
}

/** How far a graph's drawn outline reaches from its centre, as a fraction of `size`. The
 *  silhouette is normalized so its LONGER bbox axis is 1, which bounds the answer between
 *  0.5 (a round blob) and about 0.71 (a chain lying corner to corner, which the lattice's
 *  -45 degree rotation makes of a lot of graphs). Packing on the real figure rather than
 *  the worst case is most of what lets round graphs sit close. Read off the path's own
 *  points — quadratic control points included, which only ever over-reach. */
const reachCache = new Map<string, number>();
function reachOf(path: string): number {
  if (!path) return Math.SQRT1_2;
  let reach = reachCache.get(path);
  if (reach !== undefined) return reach;
  const nums = path.match(/-?\d*\.?\d+(?:e-?\d+)?/gi)?.map(Number) ?? [];
  reach = 0;
  for (let i = 0; i + 1 < nums.length; i += 2) reach = Math.max(reach, Math.hypot(nums[i], nums[i + 1]));
  reach = reach > 0 ? Math.min(Math.SQRT1_2 + 0.05, reach) : Math.SQRT1_2;
  if (reachCache.size > 500) reachCache.clear();
  reachCache.set(path, reach);
  return reach;
}

/** Newest first; a graph never opened on this device (recency 0) after every one that
 *  was, and `recentId` ahead of its equals — it is the fallback "most recent" when nothing
 *  has any history yet. Ids break the remaining ties so the order is the same every run. */
function byRecency(recentId: string | null) {
  return (a: MapEntry, b: MapEntry) =>
    (b.recency - a.recency)
    || (a.id === recentId ? -1 : b.id === recentId ? 1 : 0)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** How many directions around each placed graph a newcomer is tried in. */
const PACK_ANGLES = 24;
/** How strongly a newcomer prefers the side of the map that has less on it, as a share of
 *  its distance from the centre. Enough to break the ties that every spot hugging a round
 *  centre is tied on — without it they all resolve to the first direction tried, and a
 *  small library grows down one side — and far too little to trade a spot close in for
 *  one further out. */
const PACK_BALANCE = 0.3;

// Every graph packed against every other, newest first (so it lands nearest the shared
// centre), each dropped at the nearest spot that clears
// everything already placed (see freeSpot). One mechanism for the whole map rather than a
// cluster in a circle with concentric rings of the rest strung round it: rings
// read as a target on a dartboard, all perfect arcs and even spacing, and a map of ideas
// isn't that regular. Packed this way the boundary comes out the way a real cluster of
// land does — irregular, denser where big graphs anchor it, thinner where only small ones
// have found a gap — an archipelago's coastline rather than a rangefinder's rings.
//
// Re-run whenever a lazy tier arrives, same as the ring version was: a newly loaded graph
// that is newer than some already placed slots in ahead of them in insertion order, so it
// still contests the close-in spots rather than only ever landing on the outside.
export function packEntries(entries: MapEntry[], recentId: string | null): PlacedEntry[] {
  if (entries.length === 0) return [];
  const order = byRecency(recentId);
  const all = [...entries].sort(order);

  const out: PlacedEntry[] = [];
  const discs: { x: number; y: number; r: number }[] = [];
  for (const entry of all) {
    const size = sizeFor(entry.span);
    const r = size * reachOf(entry.path) + gapFor(size) / 2;
    const p = discs.length === 0 ? { x: 0, y: 0 } : freeSpot(discs, r);
    discs.push({ ...p, r });
    out.push({ entry, size, ...p });
  }
  return out;
}

/** The free spot for a disc of radius `r` nearest the centre. Candidates are the spots just
 *  touching each placed disc, round the compass; the winner is the nearest that overlaps
 *  nothing, nudged toward the emptier side (PACK_BALANCE). */
function freeSpot(discs: { x: number; y: number; r: number }[], r: number): { x: number; y: number } {
  // The direction the map is already heavy in, weighted by area.
  let cx = 0;
  let cy = 0;
  for (const d of discs) { cx += d.x * d.r * d.r; cy += d.y * d.r * d.r; }
  const cl = Math.hypot(cx, cy);
  const hx = cl > 0 ? cx / cl : 0;
  const hy = cl > 0 ? cy / cl : 0;

  const candidates: { x: number; y: number }[] = [];
  for (const d of discs) {
    for (let k = 0; k < PACK_ANGLES; k++) {
      const t = (2 * Math.PI * k) / PACK_ANGLES - Math.PI / 2;
      candidates.push({ x: d.x + (d.r + r) * Math.cos(t), y: d.y + (d.r + r) * Math.sin(t) });
    }
  }
  let best: { x: number; y: number } | null = null;
  let bestScore = Infinity;
  for (const c of candidates) {
    const dist = Math.hypot(c.x, c.y);
    const score = dist * (1 + PACK_BALANCE * (dist > 0 ? (c.x * hx + c.y * hy) / dist : 0));
    if (score >= bestScore) continue;
    // Strictly clear of every placed disc, less a hair for the tangent spots themselves.
    let clear = true;
    for (const d of discs) {
      const need = d.r + r - 1e-6;
      const dx = c.x - d.x;
      const dy = c.y - d.y;
      if (dx * dx + dy * dy < need * need) { clear = false; break; }
    }
    if (!clear) continue;
    best = c;
    bestScore = score;
  }
  // Always found: the spot touching the outermost disc on its far side is clear of the
  // rest by construction. Guarded anyway rather than asserted.
  return best ?? { x: 0, y: -(Math.max(...discs.map((d) => Math.hypot(d.x, d.y) + d.r)) + r) };
}

export type Transform = { x: number; y: number; scale: number };

/** How a graph's own layout units map into the world footprint the map gave it: one
 *  scale factor and the detail bbox centre it's measured from. Shared by the render pass
 *  and by panel-driven camera moves, which must agree about where a node IS — and which
 *  can't both read `frames`, since that list is culled to what's on screen. */
export function fitOf(size: number, detail: GraphDetail | null): { fit: number; span: number; dcx: number; dcy: number } {
  if (!detail) return { fit: 0, span: 0, dcx: 0, dcy: 0 };
  const bw = Math.max(1, detail.bounds.x1 - detail.bounds.x0);
  const bh = Math.max(1, detail.bounds.y1 - detail.bounds.y0);
  const span = Math.max(bw, bh);
  return {
    fit: size / span,
    span,
    dcx: (detail.bounds.x0 + detail.bounds.x1) / 2,
    dcy: (detail.bounds.y0 + detail.bounds.y1) / 2,
  };
}

/** What a single placed graph should draw this frame. Everything here is derived per
 *  render from the camera; nothing about a tier is stored, so there is no state to get
 *  out of sync with the transform. */
export interface Frame extends PlacedEntry {
  detail: GraphDetail | null;
  /** Camera-space top-left and size of the footprint, for culling and label placement. */
  screenSize: number;
  groupAlpha: number;
  nodeAlpha: number;
  /** Layout-units-to-world factor that fits `detail` into this footprint, the span it
   *  was measured over, and the detail bbox centre. All zero when there is no detail. */
  fit: number;
  span: number;
  dcx: number;
  dcy: number;
  /** How big this graph's node emoji are on screen right now — what the tiers key on. */
  emojiPx: number;
  dimmed: boolean;
}

/** Is this world point inside the shape the reader can see for this graph?
 *
 *  A blob is an organic outline, and its bounding square is a great deal larger than it —
 *  most of a ring's clear ground falls inside some blob's box. Testing the box alone put
 *  a fat invisible halo around every graph that both selected it from empty ground and
 *  swallowed the click-outside gesture that ascends the hierarchy. The path is what is
 *  drawn, so the path is what is hit; the box survives as the cheap pre-filter in front
 *  of it, and as the answer for a blob with no path at all. */
export function pointInBlob(f: Frame, worldX: number, worldY: number): boolean {
  const half = f.size / 2;
  if (Math.abs(f.x - worldX) > half || Math.abs(f.y - worldY) > half) return false;
  // Once detail has arrived the outline is traced from real node positions and drawn
  // through `fit`; before it, the cached silhouette is drawn through `size`. Each is
  // tested in the frame it is drawn in.
  if (f.detail?.outline && f.fit > 0) {
    return pointInPath(f.detail.outline, (worldX - f.x) / f.fit + f.dcx, (worldY - f.y) / f.fit + f.dcy);
  }
  if (f.entry.path) {
    return pointInPath(f.entry.path, (worldX - f.x) / f.size, (worldY - f.y) / f.size);
  }
  // No path: the blob renders as a circle, so hit it as one.
  return Math.hypot(f.x - worldX, f.y - worldY) <= half;
}

/** Base lattice pitch in world units, and the on-screen pitch the grid aims to hold. The
 *  step doubles/halves in powers of two as you zoom so line density stays put — the grid
 *  reads as texture at every altitude rather than dissolving or turning into a solid fill. */
export const GRID_BASE = 60;
export const GRID_TARGET_PX = 46;
/** The lattice layout bakes a fixed -45 degree rotation into its node positions
 *  (squareLattice.ts); the map's ground grid uses the same angle so the surface graphs
 *  sit on runs along the same axes they were laid out on. */
export const GRID_ANGLE = -45;

/** Where a graph's own name lands this frame, once the camera has been consulted.
 *  Computed in MapView rather than in MapLabels because names have to be thinned
 *  against EACH OTHER, across graphs. */
export interface TitlePlacement {
  text: string;
  x: number;
  y: number;
  fontSize: number;
  opacity: number;
}

/** Room the sticky graph name leaves for the chrome it would otherwise slide under once
 *  you're zoomed inside a graph: the header, and below it the trail saying where you are,
 *  which is on screen in exactly the case that makes the name stick. */
const TITLE_TOP_INSET = 104;

/** Every graph's name is set at one size, whatever its footprint.
 *
 *  This used to scale with the blob, on the reasoning that a map grows a place name as
 *  its region grows. That misreads what a map is doing: it sizes names by CATEGORY —
 *  country, city, town — in a few discrete steps, and every city at a given zoom gets the
 *  same name. The size is a claim about what KIND of place this is. Here there is only
 *  one kind. Sizing by footprint said a big graph is a more important graph, which isn't
 *  true, and said it twice, since the blob is already right there being big.
 *
 *  It also cost legibility at both ends: the floor put 9px smudges under small graphs and
 *  the ceiling had large ones shouting at 38px, a range that widened when footprints
 *  became span-proportional. A graph too small to carry its name now simply doesn't get
 *  one until you come closer (TITLE_FROM), which is what the fade was always for. */
const TITLE_PX = 17;
/** The other two tiers, for the same reason and on the same principle: a map's labels are
 *  chrome at a fixed size per KIND of thing, and zooming in reveals more of them rather
 *  than enlarging the ones already there. The three sizes are the whole hierarchy — a
 *  graph's name over its regions' names over its nodes' — and they only work as a
 *  hierarchy if they hold still. Group names used to run to 26px at depth, which put them
 *  above the graph's own name and inverted it. */
export const GROUP_LABEL_PX = 13;
export const NODE_LABEL_PX = 12;
/** Apparent footprint (px) at which a graph starts to claim its name. Low, because at a
 *  fixed size there is no longer a floor below which a name renders as a smudge — a small
 *  blob simply gets a name wider than itself, which is what a map does for a village. The
 *  limit on how many names show is collision (see the `titles` memo), not blob size, so
 *  zooming in reveals more names rather than enlarging the ones already there. */
const TITLE_FROM = 34;
const TITLE_TO = 64;

/** The `owner/repo#123` a pull request graph's title ends with. */
const PR_REF = /\(([\w.-]+\/[\w.-]+#\d+)\)\s*$/;

export function titleFor(f: Frame, transform: Transform, viewport: { w: number; h: number }, insetLeft: number): TitlePlacement | null {
  const sx = transform.x + f.x * transform.scale;
  const sy = transform.y + f.y * transform.scale;
  const half = f.screenSize / 2;

  const fontSize = TITLE_PX;
  // Gone again by the time the nodes are in: at that zoom the reader is down among the
  // nodes (tethering frames one at a 28px emoji, past NODES_TO_PX), the panel already
  // carries the graph's name, and a name pinned over the top of the map only covers them.
  const opacity = ramp(f.screenSize, TITLE_FROM, TITLE_TO) * (1 - f.nodeAlpha);
  if (opacity <= 0.001) return null;

  // Sits outside the blob in the negative space above the graph, close enough to
  // remain clearly associated with it. Once zoomed inside the graph, it sticks to
  // the top of the viewport so the label remains visible as the graph scrolls past.
  const blobTop = f.detail && f.fit > 0
    ? transform.y + (f.y + (f.detail.bounds.y0 - f.dcy) * f.fit) * transform.scale
    : sy - half;
  const outsideY = blobTop - (fontSize * 0.5 + 8);
  const stickY = Math.max(TITLE_TOP_INSET, outsideY);

  const vx0 = Math.max(insetLeft, sx - half);
  const vx1 = Math.min(viewport.w, sx + half);
  const stickX = vx1 > vx0 ? (vx0 + vx1) / 2 : sx;

  // The graph name is positioned in the centre of the graph blob when group and
  // node labels are hidden. Once group labels or node labels get shown, it glides outside
  // the blob into negative space above it.
  const hasGroups = Boolean(f.detail && f.detail.groups.length > 0);
  const revealAlpha = hasGroups ? f.groupAlpha : (f.detail ? f.nodeAlpha : 0);

  const targetY = outsideY + (stickY - outsideY) * revealAlpha;
  const x = sx + (stickX - sx) * revealAlpha;
  const y = sy + (targetY - sy) * revealAlpha;

  // A pull request goes by its reference (owner/repo#123) unless its whole title fits
  // across the graph: zoomed out, long titles run into each other and off the screen;
  // zoomed in, the name is pinned to the top edge while the reading panel beside it
  // already carries the full title.
  const full = f.entry.title.toUpperCase();
  const prRef = PR_REF.exec(f.entry.title)?.[1];
  const short = prRef && (revealAlpha > 0.5 || labelWidth(full, fontSize) > f.screenSize);
  return {
    text: short ? prRef : full,
    x,
    y,
    fontSize,
    opacity,
  };
}
