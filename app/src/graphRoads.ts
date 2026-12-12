// The marks between regions: a road where two stand on the same ground, a sea lane where
// they don't, and where each one goes so that it crosses nothing it shouldn't. Regions are
// given as shores (a union of discs, cut against their neighbours'), and all of it is
// geometry: nothing here knows what a graph is.
import type { DetailGroup, DetailGroupLink } from "./detailLayout";

/** GraphView draws nodes at r=20 in layout units; matching it keeps the map's deepest
 *  zoom and the graph you land on after clicking visually continuous. */
export const NODE_RADIUS = 20;
/** How long a road is — all of them, wherever they sit. Below this a mark reads as a
 *  smudge on the frontier rather than as a road over it, and above it a mark between two
 *  regions stops being a crossing and becomes a wall down the middle of the ground between
 *  them.
 *
 *  Flat, in the units the NODES are drawn in, rather than scaled to the regions it joins,
 *  which is what it used to be. A road is read against the terrain immediately around it,
 *  and the one thing on this map drawn at a fixed size everywhere is a node; scaling to
 *  the disc radius instead made a link between two big regions on a widely spaced graph
 *  six node-widths long, which is not a crossing of the ground between them but a wall
 *  down the middle of it. */
const BRIDGE_SPAN = 2.2 * NODE_RADIUS;
/** The floor the clamp can't go below. A road whose ends were fitted exactly to a sliver
 *  of ground would vanish; better a mark that overhangs a coast by a few units than no
 *  mark at all. */
const BRIDGE_REACH_FLOOR = 0.3 * NODE_RADIUS;
/** The sideways shifts a road tries, in order, to get out of the way of what is already
 *  drawn (see roadCost). Zero first: a road belongs on the line between the two places it
 *  joins, and moves off it only to avoid landing on top of something. */
const ROAD_SHIFTS = [0, NODE_RADIUS * 0.9, -NODE_RADIUS * 0.9, NODE_RADIUS * 1.8, -NODE_RADIUS * 1.8];
/** How far along the run a FLOATING bridge may step from the frontier it wants to stand
 *  on, in layout units. Zero first, for the same reason zero comes first in ROAD_SHIFTS:
 *  that is where a crossing belongs, and it moves off it only to find clear ground. */
const BRIDGE_SLIDES = [0, NODE_RADIUS, -NODE_RADIUS, NODE_RADIUS * 2, -NODE_RADIUS * 2];
/** What a floating bridge pays per unit of that step. Worth a couple of crossings at the
 *  far end of its range: without it the search parks the mark wherever happens to be
 *  emptiest, and where it stands is a claim about where the two ends meet. */
const BRIDGE_SLIDE_DRIFT = 0.35;
/** How many points along a floating bridge are asked whether they are standing on land,
 *  and how far inland each of them has to be — about the mark's own half-width, so the
 *  ribbon doesn't hang over the coast it is drawn on. */
const BRIDGE_LAND_SAMPLES = 8;
const BRIDGE_LAND_MARGIN = NODE_RADIUS * 0.25;
/** The nearest a road's colour change is allowed to get to either of its own ends, as a
 *  fraction of its length. */
const SEAM_MARGIN = 0.18;
/** How close two marks may come before they read as one tangle. */
const ROAD_CLEARANCE = NODE_RADIUS * 0.8;
/** What each kind of crowding costs when a road picks its shift. Landing on another mark
 *  is the one that actually confuses the picture — two roads on top of each other say
 *  neither of the two things they were drawn to say — so it far outweighs passing over a
 *  node, which a road crossing a graph cannot avoid doing anyway. */
const ROAD_ON_ROAD = 100;
const ROAD_ON_NODE = 1;
/** The most a road pays for running under one of the graph's own edges, charged in
 *  proportion to how much of its length does. A road that crosses an edge transversally
 *  spends a sample or two on it and pays almost nothing — a mark spanning a frontier in a
 *  graph full of edges cannot avoid crossing some, and pretending otherwise would send
 *  every road off on a detour. A road lying ALONG an edge pays the lot: that is the case
 *  where the two marks stop being separately readable, which is the whole complaint.
 *  Below ROAD_ON_ROAD either way — two roads on top of each other is still the worse
 *  picture, since neither of them can be read at all. */
const ROAD_ON_EDGE = 60;
/** How close a road may come to an edge before it counts as lying on it. Tighter than
 *  ROAD_CLEARANCE, which is the distance between two marks of the same weight: a road is
 *  about 4 units to the side of its centreline and an edge ribbon 1.5, so anything past
 *  their sum plus a little air is clear ground, and a wider test would flag edges the road
 *  is nowhere near and leave the shift search nothing to choose between. */
const EDGE_CLEARANCE = NODE_RADIUS * 0.4;
/** Per unit of sideways drift, so among shifts that are equally clear the road stays as
 *  near as it can to the line between the two places it joins. */
const ROAD_DRIFT = 0.02;
/** How many points along a road are tested against what is already drawn. */
const ROAD_SAMPLES = 12;
/** What a road pays for standing on a THIRD region's ground — one that is neither end nor
 *  anything containing either. Past every other price put together, so any placement that
 *  stays off foreign ground wins; still a price rather than a veto, so a link with no clean
 *  placement at all is drawn where it always was instead of vanishing. A road on someone
 *  else's territory says the two ends meet there, which is the one thing it must not say. */
const ROAD_ON_FOREIGN = 10_000;
/** How many of the closest member pairs between two regions are tried, nearest first, for
 *  one whose straight run crosses no third region. Bounded because the pair count is the
 *  product of the two member counts; the pairs worth having are the near ones anyway. */
const ANCHOR_PAIRS = 32;
/** How far a node end stands off its own disc, so a route meets the rim rather than the
 *  centre. Matches the radius the map draws nodes at. */
const NODE_STANDOFF = NODE_RADIUS + 4;
/** How far inside its true union of discs a region's DRAWN coastline sits, as a fraction
 *  of the disc radius — see Shore.inset. Small: the smoothing pass only cuts a convex
 *  corner by a fraction of the decimation epsilon, so this is here to tuck a port under
 *  the coast it sits on rather than to close a visible gap. */
export const COAST_INSET = 0.03;

/** One end of a route: where it is anchored, and the union of discs (if any) it has to
 *  leave from. A region leaves from its coastline; a node leaves from its own rim. */
export interface Shore {
  id: string;
  cx: number;
  cy: number;
  discs: { x: number; y: number }[];
  /** The claims this shore's ground was divided against — empty for a node, which is
   *  drawn as its own whole disc and shares its ground with nobody. */
  rivals: { x: number; y: number }[];
  /** Which landmasses this shore stands on (see landmasses). Two shores sharing one are
   *  joined by ground, and a link between them is a road; two that share none are on
   *  separate islands, and only then is there a sea for a lane to sail. */
  ground: number[];
  /** A plain node rather than a region. A node stands ON the landmass — you reach it over
   *  ground, never by sea — so a link with one at either end is always a road. */
  isNode: boolean;
  r: number;
  tint: string | null;
  nesting: number;
  /** How far inside the true union of discs the coastline the reader SEES actually sits,
   *  as a fraction of `r`. The tracer decimates its marching-squares loop and then
   *  curves through edge midpoints, and both of those cut convex corners inward — which
   *  is exactly where a port lands, since a port faces outward. Without this a
   *  mathematically correct port reads as floating a little way off its own coast. Zero
   *  for a node, whose rim is drawn as the true circle. */
  inset: number;
}

export type Pt = { x: number; y: number };

/** How far (x, y) lies inside the ground this shore actually HOLDS: positive within,
 *  negative outside, and the magnitude is the clearance either way.
 *
 *  Two conditions, whichever binds harder. Inside its own union of discs — the coast — and
 *  on its own side of the border with its nearest rival, which is the bisector between
 *  the two nearest discs and where traceTerritories cut the overlap in half. Reading only
 *  the first, as this did while regions were drawn on top of each other, puts a port in
 *  the half of the old overlap that now belongs to the neighbour.
 *
 *  Assumes one radius across the scope, which is what the map traces with: the bisector
 *  of two claims is only the halfway line between two discs when they are the same size. */
function shoreDepth(shore: Shore, x: number, y: number): number {
  let own = -Infinity;
  for (const d of shore.discs) own = Math.max(own, shore.r - Math.hypot(x - d.x, y - d.y));
  if (shore.rivals.length === 0) return own;
  let other = -Infinity;
  for (const d of shore.rivals) other = Math.max(other, shore.r - Math.hypot(x - d.x, y - d.y));
  return Math.min(own, (own - other) / 2);
}

/** Is (x, y) within this shore's union of discs? */
function inShore(shore: Shore, x: number, y: number): boolean {
  return shoreDepth(shore, x, y) >= 0;
}

/** The two points of closest approach between two shores, as member-disc centres.
 *
 *  A route leaves from the coast that FACES its destination, and for a bent region —
 *  an L, or the diagonal chain the lattice's -45 degree rotation makes of any run of
 *  nodes — that coast is nowhere near the line between the two bbox centres. */
function nearestDiscs(from: Shore, to: Shore, foreignAt: (x: number, y: number) => boolean): { a: Pt; b: Pt } {
  const pairs: { a: Pt; b: Pt; d: number }[] = [];
  for (const a of from.discs) {
    for (const b of to.discs) pairs.push({ a, b, d: Math.hypot(a.x - b.x, a.y - b.y) });
  }
  if (pairs.length === 0) return { a: { x: from.cx, y: from.cy }, b: { x: to.cx, y: to.cy } };
  pairs.sort((p, q) => p.d - q.d);
  // The closest pair whose straight run between them stays off every third region. A
  // region whose members fall into separate patches can have its nearest patch to the
  // other end sitting right behind somebody else's territory — and every mark built on
  // that pair then lands on that somebody, joining two places at a frontier neither of
  // them has. Nearest overall only when no pair gets through clean.
  for (const p of pairs.slice(0, ANCHOR_PAIRS)) {
    if (foreignSamples(p.a, p.b, from.r, foreignAt) === 0) return p;
  }
  return pairs[0];
}

/** How many points along a-b, spaced about half a disc radius apart, stand on a third
 *  region's ground. */
function foreignSamples(a: Pt, b: Pt, r: number, foreignAt: (x: number, y: number) => boolean): number {
  const n = Math.min(48, Math.max(ROAD_SAMPLES, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (r / 2))));
  let count = 0;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    if (foreignAt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)) count++;
  }
  return count;
}

/** Where a route leaves a shore: from the member disc `anchor`, heading toward (tx, ty).
 *
 *  A region's outline is the union of its members' discs (silhouette.ts traces exactly
 *  that), so the exit point is where the outgoing ray last leaves that union. Marched
 *  and bisected rather than solved as the FARTHEST ray-circle intersection, which is what
 *  this did: the farthest hit is only on the union's boundary when the union is
 *  unbroken along the ray, so a region whose members fall into two lobes handed back a
 *  point on the far lobe's coast with open water in between.
 *
 *  The anchor has to be a disc centre — a point inside the shore's own ground by
 *  construction, since no rival disc of the same radius can reach a disc's own centre
 *  more deeply than it does. That holds only while one radius is used across a scope,
 *  which is what the map traces with; entities of mixed radii (silhouette.ts's
 *  radiusOverrides) would break it.
 *  Casting from the bbox centre, as this used to, is the bug this whole routine grew
 *  around: that centre is not in the shape at all whenever a region is bent, and a ray
 *  from outside either misses every disc, leaving the port adrift at that centre in open
 *  water, or exits through the FAR coast and sends the lane back across the region it
 *  was supposed to be leaving. */
function portFrom(shore: Shore, anchor: Pt, tx: number, ty: number): Pt {
  const dx = tx - anchor.x;
  const dy = ty - anchor.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 0)) return { x: anchor.x, y: anchor.y };
  const ux = dx / len;
  const uy = dy / len;
  // The union can reach no farther than its most distant member plus one radius.
  let limit = shore.r;
  for (const d of shore.discs) limit = Math.max(limit, Math.hypot(d.x - anchor.x, d.y - anchor.y) + shore.r);

  const step = shore.r / 3;
  let inside = 0;
  let outside = step;
  while (outside <= limit && inShore(shore, anchor.x + ux * outside, anchor.y + uy * outside)) {
    inside = outside;
    outside += step;
  }
  for (let i = 0; i < 16; i++) {
    const mid = (inside + outside) / 2;
    if (inShore(shore, anchor.x + ux * mid, anchor.y + uy * mid)) inside = mid;
    else outside = mid;
  }
  const t = Math.max(0, inside - shore.r * shore.inset);
  return { x: anchor.x + ux * t, y: anchor.y + uy * t };
}

/** How many directions `DetailGroup.reach` is measured in, evenly around the circle from
 *  due east. Sixteen rather than the eight the labels' own candidate angles need: a name
 *  is a long bar and has to clear the coast across the whole span it covers, not only at
 *  the one angle its centre sits on, and at 45-degree resolution a lobe sitting between
 *  two samples is invisible to it. */
const REACH_STEPS = 16;
export const REACH_ANGLES = Array.from({ length: REACH_STEPS }, (_, i) => (i * 2 * Math.PI) / REACH_STEPS);

/** How far the drawn coast of `shore` lies from (cx, cy) along (ux, uy) — the LAST point
 *  on the ray that is still on this shore's ground, not the first.
 *
 *  The last, because the anchor is a bounding-box centre and a bent region's is out at sea:
 *  a ray from there can cross open water, reach the region, and leave it again, and the
 *  first crossing is the near shore of a bay rather than the far coast a name should sit
 *  outside of. Zero when the ray never meets the region at all. */
export function outerReach(shore: Shore, cx: number, cy: number, ux: number, uy: number): number {
  let limit = shore.r;
  for (const d of shore.discs) limit = Math.max(limit, Math.hypot(d.x - cx, d.y - cy) + shore.r);
  const step = shore.r / 3;
  let lastIn = -1;
  for (let t = 0; t <= limit; t += step) {
    if (onShore(shore, cx + ux * t, cy + uy * t)) lastIn = t;
  }
  if (lastIn < 0) return 0;
  let inside = lastIn;
  let outside = Math.min(limit + step, lastIn + step);
  for (let i = 0; i < 12; i++) {
    const mid = (inside + outside) / 2;
    if (onShore(shore, cx + ux * mid, cy + uy * mid)) inside = mid; else outside = mid;
  }
  return inside;
}

/** Is (x, y) on the ground this shore is DRAWN as holding? The drawn coastline sits a
 *  little inside the true one (see Shore.inset), and a mark meant to stand on a region
 *  has to clear that, not merely the mathematics. */
function onShore(shore: Shore, x: number, y: number): boolean {
  return shoreDepth(shore, x, y) >= shore.r * shore.inset;
}

/** How far a mark can run from (x, y) along the unit vector (ux, uy) and still stand on
 *  `shore`'s ground, up to `max` — marched and then bisected, the same way portFrom finds
 *  the point where a route leaves a coast, since it is the same clipped union of discs
 *  answering both questions.
 *
 *  Measured from the first step out, never from (x, y) itself. This is called with a port
 *  as its start, and a port sits ON a coastline — the line where that shore reads exactly
 *  zero depth — so testing the start point itself would report no ground anywhere and
 *  collapse every crossing to its floor. Zero only when there is no ground even one step
 *  in, which means the port is not where the geometry said it was. */
function reachInto(shore: Shore, x: number, y: number, ux: number, uy: number, max: number): number {
  const step = max / 8;
  let inside = 0;
  while (inside + step <= max && onShore(shore, x + ux * (inside + step), y + uy * (inside + step))) {
    inside += step;
  }
  if (inside <= 0) return 0;
  if (inside >= max) return max;
  let outside = inside + step;
  for (let i = 0; i < 12; i++) {
    const mid = (inside + outside) / 2;
    if (onShore(shore, x + ux * mid, y + uy * mid)) inside = mid;
    else outside = mid;
  }
  return inside;
}

/** How far a point lies INSIDE anything a route has to miss — 0 out on open water. For a
 *  sea lane that "anything" is the landmass itself, all of it: a lane is the one mark on
 *  this map that claims to be sailing, so the ground it crosses has to be none. */
function depthInside(obstacles: Shore[], x: number, y: number): number {
  let worst = 0;
  for (const o of obstacles) worst = Math.max(worst, shoreDepth(o, x, y));
  return worst;
}

/** The coast of a region, as a route sees it. */
export function regionShore(g: DetailGroup): Shore {
  return {
    id: g.id, cx: g.cx, cy: g.cy, discs: g.discs, rivals: g.rivals, ground: g.ground,
    r: g.discR, tint: g.tint, nesting: g.nesting, inset: COAST_INSET, isNode: false,
  };
}

/** The rim of a single node, as a route sees it. */
export function nodeShore(id: string, p: { x: number; y: number }, ground: number): Shore {
  return {
    id, cx: p.x, cy: p.y, discs: [{ x: p.x, y: p.y }], rivals: [], ground: [ground],
    r: NODE_STANDOFF, tint: null, nesting: 0, inset: 0, isNode: true,
  };
}

/** Are these two joined by ground? */
function sharesGround(a: Shore, b: Shore): boolean {
  return a.ground.some((g) => b.ground.includes(g));
}

/**
 * Which piece of ground each member stands on.
 *
 * Two discs closer together than twice the radius overlap, which is exactly when the
 * coastline runs round both of them as one shape — so these numbers are the islands the
 * reader can see, and "same number" is the same thing as "you could walk there".
 */
export function landmasses(nodes: { id: string; x: number; y: number }[], r: number): Map<string, number> {
  const parent = nodes.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  };
  const reach = 2 * r;
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      if (Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y) >= reach) continue;
      const a = find(i), b = find(j);
      if (a !== b) parent[a] = b;
    }
  }
  const out = new Map<string, number>();
  nodes.forEach((n, i) => out.set(n.id, find(i)));
  return out;
}

/** Distance from `p` to the segment a-b. */
function pointToSegment(p: Pt, a: Pt, b: Pt): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  if (len2 < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2));
  return Math.hypot(p.x - (a.x + t * abx), p.y - (a.y + t * aby));
}

/** A cubic's point at t. */
function cubicAt(a: Pt, c1: Pt, c2: Pt, b: Pt, t: number): Pt {
  const mt = 1 - t;
  const w0 = mt * mt * mt;
  const w1 = 3 * mt * mt * t;
  const w2 = 3 * mt * t * t;
  const w3 = t * t * t;
  return {
    x: w0 * a.x + w1 * c1.x + w2 * c2.x + w3 * b.x,
    y: w0 * a.y + w1 * c1.y + w2 * c2.y + w3 * b.y,
  };
}

/** Samples across a candidate route's interior, when testing it against the coastlines it
 *  must miss. The ends are on their own coasts and are allowed to be "inside" the region
 *  they belong to, so neither endpoint is sampled. */
const ROUTE_SAMPLES = 16;
/** Added to every push, so a route that has just cleared a coast ends up standing off it
 *  rather than grazing it — and so a half with nothing in its way still drifts outward
 *  with its neighbour instead of being dragged back into the coast that neighbour got
 *  past. In layout units, where a node is NODE_RADIUS across. */
const ROUTE_MARGIN = 10;

/** Keep a lane off the land.
 *
 *  Deliberately not a general obstacle router. A graph has a handful of regions, not
 *  hundreds, and most lanes cross none of them — so this shoots the straight line, samples
 *  it against the coastlines it must miss, and pushes the cubic's control points
 *  perpendicular by the depth it found. A few passes settle every pair in the samples, and
 *  each lane is solved on its own: nothing here is a global constraint, which is the whole
 *  reason it stays cheap as a graph grows.
 *
 *  Two things it does that the single-control-point version couldn't. Each half of the
 *  run is pushed by what THAT half hit, so a route squeezing past one region on its way
 *  out doesn't have to swing its far end just as wide; and both sides of the run are
 *  tried and the cheaper clear one kept, rather than guessing a side from where the
 *  obstacle centres sit — a guess that is wrong exactly when it matters, with regions on
 *  both sides. */
function routeAround(a: Pt, b: Pt, obstacles: Shore[]): { c1: Pt; c2: Pt; clear: boolean } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  // Evenly spaced control points draw the straight line, which is the right route
  // whenever there is nothing in the way.
  const base1 = { x: a.x + dx / 3, y: a.y + dy / 3 };
  const base2 = { x: a.x + (2 * dx) / 3, y: a.y + (2 * dy) / 3 };
  if (!(len > 0) || obstacles.length === 0) return { c1: base1, c2: base2, clear: true };

  // Unit normal to the run — the one direction a control point can move without
  // lengthening the route into a detour.
  const nx = -dy / len;
  const ny = dx / len;
  // However far out a detour is allowed to swing. A route that cannot get clear inside
  // this is better drawn crossing something than looping off across the whole graph.
  const maxOff = len * 1.5 + ROUTE_MARGIN * 4;

  let best: { c1: Pt; c2: Pt; worst: number; cost: number } | null = null;
  for (const side of [1, -1]) {
    let off1 = 0;
    let off2 = 0;
    for (let pass = 0; pass < 8; pass++) {
      const c1 = { x: base1.x + nx * off1 * side, y: base1.y + ny * off1 * side };
      const c2 = { x: base2.x + nx * off2 * side, y: base2.y + ny * off2 * side };
      // Penetration is charged to the half it happened in: each control point governs
      // its own end of the curve, so that is the one with any leverage over it.
      let w1 = 0;
      let w2 = 0;
      let cost = 0;
      let prev = a;
      for (let i = 1; i < ROUTE_SAMPLES; i++) {
        const t = i / ROUTE_SAMPLES;
        const p = cubicAt(a, c1, c2, b, t);
        const pen = depthInside(obstacles, p.x, p.y);
        if (t < 0.5) w1 = Math.max(w1, pen); else w2 = Math.max(w2, pen);
        cost += Math.hypot(p.x - prev.x, p.y - prev.y);
        prev = p;
      }
      cost += Math.hypot(b.x - prev.x, b.y - prev.y);
      const worst = Math.max(w1, w2);
      if (worst <= 0) {
        // Clear. Keep it if it is the shorter of the two sides tried.
        if (!best || best.worst > 0 || cost < best.cost) best = { c1, c2, worst, cost };
        break;
      }
      if (!best || worst < best.worst) best = { c1, c2, worst, cost };
      if (off1 >= maxOff && off2 >= maxOff) break;
      // A control point pulls the curve about three quarters of the way toward it at the
      // parameter it governs, so clearing a penetration of `w` costs rather more than `w`
      // in control-point travel. Both ends move each pass — a half that is already clear
      // would otherwise be left behind by its neighbour and end up dragged back into the
      // coast it had got past.
      off1 = Math.min(maxOff, off1 + 1.6 * w1 + ROUTE_MARGIN);
      off2 = Math.min(maxOff, off2 + 1.6 * w2 + ROUTE_MARGIN);
    }
  }
  return best ? { c1: best.c1, c2: best.c2, clear: best.worst <= 0 } : { c1: base1, c2: base2, clear: false };
}

/** The hull of a cubic contains the curve, so boxing its four points boxes the route —
 *  the same conservative direction `rotatedPathBounds` errs in. */
function hullBounds(a: Pt, c1: Pt, c2: Pt, b: Pt) {
  return {
    x0: Math.min(a.x, c1.x, c2.x, b.x),
    y0: Math.min(a.y, c1.y, c2.y, b.y),
    x1: Math.max(a.x, c1.x, c2.x, b.x),
    y1: Math.max(a.y, c1.y, c2.y, b.y),
  };
}

/**
 * One link between two shores, and the choice of which mark it gets.
 *
 * A ROAD when the two ends stand on the same ground: solid, ticked, running straight from
 * one coast to the other however far apart they are, and shifted sideways off whatever is
 * already drawn along the way. A SEA LANE only when they don't: a dashed route between two
 * islands, bent as far as it has to be to stay in the water the whole way, and given up on
 * in favour of a road if no such route exists.
 *
 * The GROUND decides, where the distance between the two coasts used to. Distance answers
 * a different question, and answers this one wrong in both directions: two regions at
 * opposite ends of a single landmass are far apart and joined by ground the whole way, and
 * asking about distance drew that as a sea route — a dashed lane sailing over the terrain
 * between them, which is the one thing a lane must never do. Asking about the ground
 * instead makes each mark true by construction: a road is on land because there is land,
 * and a lane is on water because there was nowhere to walk.
 *
 * `drawn` is every mark already placed on this graph, which a road steps sideways to keep
 * off; each mark adds its own line to it as it goes.
 */
export function linkMark(
  from: Shore,
  to: Shore,
  land: Shore,
  nodes: Pt[],
  edges: Pt[][],
  drawn: Pt[][],
  /** Is (x, y) on a THIRD region's ground — neither end, nor anything containing either? */
  foreignAt: (x: number, y: number) => boolean,
): DetailGroupLink | null {
  // Each end's own closest member to the other end. The run is measured between THOSE
  // rather than between the two bbox centres, so a mark joins the two coasts that
  // actually face each other — and so a bent region, whose centre can be out at sea,
  // never has its route measured from a point it doesn't occupy.
  const near = nearestDiscs(from, to, foreignAt);
  const dx = near.b.x - near.a.x;
  const dy = near.b.y - near.a.y;
  const run = Math.hypot(dx, dy);
  if (!(run > 0)) return null;
  const nesting = Math.max(from.nesting, to.nesting);
  const ux = dx / run;
  const uy = dy / run;

  if (!sharesGround(from, to) && !from.isNode && !to.isNode) {
    // Two islands. The ports are cast to the LANDMASS's coast rather than to each
    // region's own — anchored at the member nearest the far island, so they still leave
    // from the right part of it — because a region can perfectly well sit inland on its
    // island, and you board a ship at the shore, not at the border with your neighbour.
    const a = portFrom(land, near.a, near.b.x, near.b.y);
    const b = portFrom(land, near.b, near.a.x, near.a.y);
    const route = routeAround(a, b, [land]);
    if (route.clear) {
      drawn.push(samplePath(a, route.c1, route.c2, b));
      return {
        from: from.id, to: to.id, nesting, causeway: false, a, c1: route.c1, c2: route.c2, b,
        seam: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        fromTint: from.tint, toTint: to.tint, bounds: hullBounds(a, route.c1, route.c2, b),
      };
    }
    // No way round: an island in the way, or two coasts that face each other across a
    // strait too narrow to sail. A road over it, then — the honest mark for a crossing
    // you would have to make on foot.
  }


  // How much open ground lies between the two coasts, along the run and SIGNED: negative
  // where they overlap, which is most of what a road is for. Read once, off the unshifted
  // ports, because it decides which KIND of mark this is — and a search that let the kind
  // change between candidates would be ranking two different marks against each other.
  const pa0 = portFrom(from, near.a, near.b.x, near.b.y);
  const pb0 = portFrom(to, near.b, near.a.x, near.a.y);
  const gap = (pb0.x - pa0.x) * ux + (pb0.y - pa0.y) * uy;
  // A road SPANS the two coasts while there is no more ground between them than the mark
  // is long, and FLOATS in the middle of that ground when there is more. Two regions with
  // half a graph of open country between them used to get a mark that ran the whole way,
  // which is a wall down the middle of that country rather than a link across it — most of
  // its length was the walking, and none of the walking was the point.
  const floating = gap > BRIDGE_SPAN;
  // Where a floating bridge would rather stand: on the frontier the reader can SEE the two
  // ends meet at, measured along the run from `from`'s coast — so that the mark's own
  // colour change lands on that line rather than somewhere in the open near it.
  //
  // Between a plain node and a region there is exactly one such line, and it is the
  // REGION's coast: a node holds no colour of its own, so everything on the node's side of
  // that coast reads as open ground and the coast is the only frontier drawn. The bridge
  // straddles it. Between two distant REGIONS there is no line at all — the ground between
  // them belongs to neither — and the middle of that ground is the neutral place for it.
  const anchor = from.isNode === to.isNode ? gap / 2 : (from.isNode ? gap : 0);
  // Half a road's length: how far it runs either side of its centre when it floats, and
  // how far it reaches in from each port when it spans.
  //
  // A spanning road takes the gap out of its reach, so that it comes to BRIDGE_SPAN
  // whether the two coasts meet, overlap, or leave a little water in between — and so that
  // it is still BRIDGE_SPAN at the moment the gap grows past what a road can span and the
  // mark floats instead. Fixing the reach and letting the gap add to it, which is what this
  // did, put a step in the middle of that: a gap one unit under the threshold got a mark
  // twice as long as the same link one unit over it.
  const want = floating
    ? BRIDGE_SPAN / 2
    : Math.min(BRIDGE_SPAN, Math.max(BRIDGE_REACH_FLOOR, (BRIDGE_SPAN - gap) / 2));

  /** Is the whole of this mark standing on the landmass?
   *
   *  A floating bridge is put down on the ground BETWEEN two regions, and that ground has
   *  to actually be there. Two regions share a landmass whenever you could walk from one
   *  to the other, and the walk is allowed to go the long way round: a bay between them
   *  leaves the straight line from coast to coast crossing open water. A road drawn there
   *  would be the one thing a road must never be — a mark claiming ground where there is
   *  none, which is the lane's job and the lane's mark. A road that spanned the whole gap
   *  never had to be asked this, since its ends were pinned inside the two regions. */
  const onGround = (p: Pt, q: Pt): boolean => {
    for (let i = 0; i <= BRIDGE_LAND_SAMPLES; i++) {
      const t = i / BRIDGE_LAND_SAMPLES;
      if (shoreDepth(land, p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t) < BRIDGE_LAND_MARGIN) return false;
    }
    return true;
  };

  /** Where the mark's two ends land if it is drawn `shift` to the side of the line between
   *  the two places it joins, and — when it floats — `slide` of the way along the ground
   *  between them. Null when that line has no ground under it at one of its ends.
   *
   *  The whole mark moves, ports included: a shifted road is the parallel line, and its
   *  ends are where THAT line leaves each coast. Sliding the head-on ports sideways
   *  instead — which is what this did — is right for a long coastline and wrong for a
   *  small one, and a plain node's coast is a single disc barely wider than the shift: it
   *  put the port off the rim entirely, failed the ground test, and left every road with a
   *  node at one end pinned to the line it was trying to get off. Which is most of the
   *  short ones, and exactly the ones lying on top of that node's own edges. */
  const endsFor = (shift: number, slide: number, float: boolean): { ba: Pt; bb: Pt } | null => {
    const ox = -uy * shift;
    const oy = ux * shift;
    if (float) {
      // A bridge of its own length, laid across the run — centred on the frontier it is
      // drawn for, and `slide` from there when that spot is taken. Kept between the two
      // coasts: past either of them it has stopped being a mark in the ground between and
      // become one inside a region.
      const along = Math.max(0, Math.min(gap, anchor + slide));
      const cx = pa0.x + ux * along + ox;
      const cy = pa0.y + uy * along + oy;
      const ba = { x: cx - ux * want, y: cy - uy * want };
      const bb = { x: cx + ux * want, y: cy + uy * want };
      return onGround(ba, bb) ? { ba, bb } : null;
    }
    // Cast from the two anchor discs, moved sideways with everything else. portFrom needs
    // an anchor standing on the shore's own ground; a disc centre always does, a disc
    // centre pushed sideways only does while the shift is smaller than the coast is wide.
    if (shift !== 0 && (!onShore(from, near.a.x + ox, near.a.y + oy) || !onShore(to, near.b.x + ox, near.b.y + oy))) return null;
    const pa = portFrom(from, { x: near.a.x + ox, y: near.a.y + oy }, near.b.x + ox, near.b.y + oy);
    const pb = portFrom(to, { x: near.b.x + ox, y: near.b.y + oy }, near.a.x + ox, near.a.y + oy);
    // Each end is measured from its OWN port, inward. Not from the midpoint between them,
    // which is only on the join when the two coasts meet there — a region against a plain
    // node's rim leaves a short strait whose middle is ground neither of them holds. A
    // port is on its own coast by construction, so walking in from it always has ground to
    // walk on, and the mark spans whatever the join turns out to be: a seam when the two
    // coasts share one, and the whole distance between them when they don't.
    const reachA = reachInto(from, pa.x, pa.y, -ux, -uy, Math.min(want, from.r));
    const reachB = reachInto(to, pb.x, pb.y, ux, uy, Math.min(want, to.r));
    if (shift !== 0 && (reachA <= 0 || reachB <= 0)) return null;
    const ta = Math.max(BRIDGE_REACH_FLOOR, reachA);
    const tb = Math.max(BRIDGE_REACH_FLOOR, reachB);
    return {
      ba: { x: pa.x - ux * ta, y: pa.y - uy * ta },
      bb: { x: pb.x + ux * tb, y: pb.y + uy * tb },
    };
  };

  // Where to put it. A road belongs on the line between the two places it joins; it steps
  // sideways off that line only to get out from under a mark that is already there, and
  // takes the smallest step that does.
  let best: { ba: Pt; bb: Pt; cost: number } | null = null;
  // Floating first, and spanning only if nothing floats: every way the ground between two
  // regions can turn out not to be walkable ends here, with the mark that never had to
  // ask — the one pinned into both of them, as long as the distance makes it.
  const floatOptions = floating ? [true, false] : [false];
  for (let i = 0; i < floatOptions.length && !best; i++) {
    const float = floatOptions[i];
    for (const shift of ROAD_SHIFTS) {
      // A spanning road has nowhere to slide to: its ends are pinned to the two coasts.
      for (const slide of float ? BRIDGE_SLIDES : [0]) {
        const ends = endsFor(shift, slide, float);
        if (!ends) continue;
        const cost = roadCost(ends.ba, ends.bb, nodes, edges, drawn)
          + (foreignSamples(ends.ba, ends.bb, from.r, foreignAt) > 0 ? ROAD_ON_FOREIGN : 0)
          + Math.abs(shift) * ROAD_DRIFT
          + Math.abs(slide) * BRIDGE_SLIDE_DRIFT;
        if (!best || cost < best.cost) best = { ...ends, cost };
      }
    }
  }
  // Ends named for the SIDE of the join they sit on: the `from` end is the one on the
  // from-region's side of it, whichever coastline it happens to touch. Always found:
  // every one of endsFor's ways out is guarded on the shift being non-zero, so the
  // unshifted candidate — the mark on the line between the two places, which is where it
  // belongs anyway — is always in the running.
  if (!best) return null;
  const { ba, bb } = best;
  // Collinear controls: a road is drawn as two straight segments, and evenly spaced
  // control points put the cubic's own midpoint exactly where they meet.
  const c1 = { x: ba.x + (bb.x - ba.x) / 3, y: ba.y + (bb.y - ba.y) / 3 };
  const c2 = { x: ba.x + (2 * (bb.x - ba.x)) / 3, y: ba.y + (2 * (bb.y - ba.y)) / 3 };
  drawn.push([ba, bb]);
  return {
    from: from.id, to: to.id, nesting, causeway: true, a: ba, c1, c2, b: bb,
    seam: territorySeam(from, to, ba, bb) ?? { x: (ba.x + bb.x) / 2, y: (ba.y + bb.y) / 2 },
    fromTint: from.tint, toTint: to.tint, bounds: hullBounds(ba, c1, c2, bb),
  };
}

/** Where along a-b a predicate flips, or null when it holds the same at both ends. */
function crossing(a: Pt, b: Pt, holds: (x: number, y: number) => boolean): number | null {
  const at = (t: number) => holds(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
  const start = at(0);
  if (start === at(1)) return null;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid) === start) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/** The point on a-b where the mark passes from one end's ground onto the other's — the
 *  frontier it is drawn across, and so the place its two colours should meet.
 *
 *  Two questions, because there are two kinds of end. Where BOTH are regions, the coasts
 *  are the same line: traceTerritories carves them out of one landmass, so each shore's
 *  depth goes negative exactly where the other's goes positive and the sign change in the
 *  difference IS the border. Where one end is a plain NODE, that reading is wrong on the
 *  map even though it is right in the mathematics — a node is drawn as a disc of terrain
 *  like any other, holding no colour of its own, so what the reader can SEE is one thing:
 *  the region's coastline, with ungrouped ground on the far side of it. The midline
 *  between a node's disc and that coast is a border only the code knows about.
 *
 *  Null when the mark crosses nothing — a bridge floating in ground neither end holds,
 *  where its own middle is the honest place for the change. */
function territorySeam(from: Shore, to: Shore, a: Pt, b: Pt): Pt | null {
  const t = from.isNode === to.isNode
    ? crossing(a, b, (x, y) => shoreDepth(from, x, y) - shoreDepth(to, x, y) > 0)
    : crossing(a, b, (x, y) => onShore(from.isNode ? to : from, x, y));
  if (t === null) return null;
  // Kept off the very ends. A frontier that runs almost along the mark rather than across
  // it puts the crossing in the last few percent, and a road with one colour and a rim of
  // another has stopped saying the thing two colours are there to say.
  const c = Math.min(1 - SEAM_MARGIN, Math.max(SEAM_MARGIN, t));
  return { x: a.x + (b.x - a.x) * c, y: a.y + (b.y - a.y) * c };
}

/** How crowded a stretch of ground is, for a road deciding whether to sit there: what it
 *  would land on top of, weighted by how much that would cost the reader. */
function roadCost(a: Pt, b: Pt, nodes: Pt[], edges: Pt[][], drawn: Pt[][]): number {
  let cost = 0;
  const samples: Pt[] = [];
  for (let i = 0; i <= ROAD_SAMPLES; i++) {
    const t = i / ROAD_SAMPLES;
    samples.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  // The graph's own edges, charged by the LENGTH of the road that runs under one rather
  // than by the fact that it touches one at all — the opposite of how another road is
  // counted just below, and for the opposite reason. Two roads either tangle or they
  // don't; a road and an edge cross all the time and only matter when they stop being two
  // marks, so what is being priced here is overlap, and a boolean can't tell a crossing
  // from a road drawn down the middle of an edge.
  let underEdge = 0;
  for (const p of samples) {
    for (const line of edges) {
      if (pointToSegment(p, line[0], line[1]) < EDGE_CLEARANCE) { underEdge++; break; }
    }
  }
  // SQUARED, so the price is on overlap rather than on contact. Straight in the fraction,
  // one sample of a transversal crossing costs 4.6 against a largest-shift drift penalty
  // of 0.72 — which is to say every road in a graph with edges over its frontiers would
  // take the widest step it has for a couple of pixels of touching, and end up drawn
  // nowhere near the line between the two places it joins. That is the failure ROAD_DRIFT
  // is there to prevent. Squaring drops a 2-in-13 crossing to under a drift's worth while
  // leaving a road drawn down the middle of an edge paying the whole of ROAD_ON_EDGE.
  const under = underEdge / samples.length;
  cost += under * under * ROAD_ON_EDGE;
  for (const line of drawn) {
    // One collision per mark, not per sample: two roads running alongside each other for
    // their whole length are one problem, and counting it by the sample would drown out
    // every other road in the sum.
    const clash = samples.some((p) => {
      for (let i = 0; i + 1 < line.length; i++) {
        if (pointToSegment(p, line[i], line[i + 1]) < ROAD_CLEARANCE) return true;
      }
      return false;
    });
    if (clash) cost += ROAD_ON_ROAD;
  }
  for (const n of nodes) if (pointToSegment(n, a, b) < NODE_RADIUS) cost += ROAD_ON_NODE;
  return cost;
}

/** A cubic as a polyline, for the marks already drawn to be measured against. */
function samplePath(a: Pt, c1: Pt, c2: Pt, b: Pt): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= ROAD_SAMPLES; i++) out.push(cubicAt(a, c1, c2, b, i / ROAD_SAMPLES));
  return out;
}
