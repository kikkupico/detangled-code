// On-demand "what's actually inside this graph" for the map screen's zoomed-in tiers
// (MapView.tsx): a real layout, its top-level groups' outlines, and every node's
// position and label.
//
// Deliberately NOT part of mapData.ts, and deliberately NOT cached in localStorage the
// way shapeCache.ts caches blob paths. A shape is derived geometry with no content in
// it; a GraphDetail carries the whole parsed Graph — every node's title AND its prose —
// because the map's details panel reads a node's content straight out of it. That is a
// real escalation over the titles this held when it only fed labels: what a stale entry
// would leak is now the graph itself. So it lives in a module-level Map for the life of
// the tab, is dropped whenever the viewer changes (clearDetail), and never touches disk.
//
// It's also lazy in the Google Maps sense: a graph's detail is fetched only once the
// reader has zoomed far enough that it would be visible, so the common case — glancing
// at the map and reading one region's card — never decrypts anything beyond what mapData
// already needed for the blob.
import { deriveViewGraph, familyTints, groupHatchAngles } from "./viewGraph";
import { SOURCE_TINT } from "./mapGeometry";
import { parseGraph } from "./parseGraph";
import { computeActiveLayout } from "./algorithms/computeLayout";
import { computeAdaptiveOpts } from "./algorithms/adaptive";
import { latticeAlgorithm } from "./algorithms/squareLattice";
import { traceTerritories, type OwnedEntity, type Outline } from "./algorithms/silhouette";
import { renderWashEdges, type RenderedEdge } from "./edgeRender";
import { loadLocalGraph } from "./storage";
import { plainish } from "./search";
import type { Graph } from "./types";
import { REL_STYLES } from "./edgeRelStyles";
import type { MapEntry } from "./mapData";

/** One searchable node, for the map's search box. Still the cheap projection of a graph
 *  — a parse and a regex strip per node, where laying the same graph out and tracing it
 *  costs hundreds of times more — which is what lets search fan out across the whole
 *  library and stay responsive between keystrokes.
 *
 *  It carries the node's prose as well as its title, because a reader looking for a half
 *  remembered passage has only the words in it to go on. That prose is decrypted content,
 *  so it lives under the same rules as the details cache: memory only, never disk, dropped
 *  on clearDetail. */
export interface IndexedNode {
  id: string;
  title: string;
  emoji: string;
  /** The body, markdown stripped (search.ts's plainish) — what a snippet is cut from. */
  text: string;
  /** `text` lowercased once at index time, so a keystroke is one indexOf per node and
   *  allocates nothing. */
  lower: string;
}

export interface DetailNode {
  id: string;
  title: string;
  /** Drawn inside the node disc, as the graph view draws it. */
  emoji: string;
  x: number;
  y: number;
}

export interface DetailGroup {
  id: string;
  title: string;
  /** Outline of the ground this group holds where its members actually sit in the full
   *  layout: its own members' discs, carved out of the landmass against every other
   *  member of its scope (`traceTerritories`), so it neither overlaps a neighbour nor
   *  leaves a gap against one. In-place, not a normalized Silhouette — silhouette.ts
   *  explains why an isolated group shape can't stand in for its live footprint. */
  path: string;
  /** Label anchor: the centre of the outline's own bounds. */
  cx: number;
  cy: number;
  /** Longer bbox axis, in layout units — label priority when two group names would
   *  collide: the bigger region keeps its name, as on any map. */
  size: number;
  /** The group's FAMILY colour (see familyTints): a top-level group's own GROUP_TINTS pick,
   *  and the same colour for everything nested inside it. Two families drawn against each
   *  other never land on the same colour, which is what makes the frontier between two
   *  territories legible; inside a family, subregions are told apart by `hatch` instead. */
  tint: string;
  /** Line-hatching angle in degrees from vertical for a nested region, distinct from its
   *  siblings' and its parent's (see groupHatchAngles); null for a top-level region, which
   *  is a plain wash. */
  hatch: number | null;
  /** Layout-unit bounding box of the outline, for positioning labels outside the blob. */
  bounds: { x0: number; y0: number; x1: number; y1: number };
  /** How many regions this one sits inside. 0 is a landmass on open water; 1+ is a
   *  region within a region, which the map holds back until the nodes arrive — an inner
   *  outline with nothing visible inside it reads as a second, mysterious shape, and the
   *  members it contains are what make it read as containment instead. */
  nesting: number;
  /** Member positions and the disc radius they were traced with — the union of discs the
   *  outline actually is. A sea lane needs it to find the point where a route leaves the
   *  coast, which a path string can't answer without parsing it back apart. */
  discs: { x: number; y: number }[];
  /** The OTHER discs this region's outline was cut against: every member of its scope
   *  that isn't its own, ungrouped ones included (see traceTerritories). The drawn coast
   *  is the union of `discs` clipped to the ground this region wins against these, so
   *  without them a lane leaves from a coastline that is no longer there — the old
   *  unclipped union, half of which now belongs to the neighbour. */
  rivals: { x: number; y: number }[];
  /** The landmasses this region's members stand on — usually one, more when a group's
   *  members fall into separate clusters. What decides whether a link to it can be sailed
   *  (see landmasses). */
  ground: number[];
  discR: number;
  /** How far this region's DRAWN coast reaches from (cx, cy), in layout units.
   *
   *  Evenly spaced from due east, REACH_STEPS of them. What the map's labels place
   *  against: a name sits just outside the coast it belongs to, and the only cheap answer to "where is the coast in this direction" used to be an
   *  ellipse fitted to the bounding box — which is wrong in both directions at once. Its
   *  aspect had to be capped, or a long thin region's ellipse reached out to a corner of a
   *  box the silhouette never comes near; and the cap then made a wide shallow region's
   *  ellipse narrower than the region, putting the name INSIDE the blob it names. This is
   *  the coastline itself, asked the same question the ports ask it.
   *
   *  Zero in a direction the coast is not in — a bent region whose bounding-box centre
   *  falls outside its own ground has rays that never meet it. */
  reach: number[];
}

/** An authored edge with a region at one end: a group naming another group as a parent,
 *  a group naming a content node, or a content node naming a group. None of them reach
 *  `edges` — deriveViewGraph turns an expanded group into a box rather than a node, so
 *  the layout never sees an edge that ends on one.
 *
 *  Drawn as a ROAD over the ground between the two, or — when there is no such ground —
 *  as a SEA LANE through the water. Either way it runs coast to coast rather than centre
 *  to centre, which is what makes the mark work where a straight connector didn't: a
 *  region has no centre worth pointing at, but it has a coast. A mark is also allowed to
 *  be long, and a lane to be curved, so a layout that knows nothing about group links can
 *  no longer make one look wrong.
 *
 *  Only links with something at both ends survive. Membership is not an edge and never
 *  appears here — a member of a region is inside it, not linked to it. */
export interface DetailGroupLink {
  /** The parent end's id — a region, or the content node the region builds on. */
  from: string;
  /** The child end's id. */
  to: string;
  /** How deep the deeper of the two ends sits. A route can't be drawn before the regions
   *  it joins are, so this gates it on the same tier they wait for. */
  nesting: number;
  /** True when the two ends stand on the same ground. There is nothing to sail, so the
   *  link draws as a solid ROAD over that ground rather than as a route through water that
   *  isn't there — the two marks the map has for the same fact, each used where it is the
   *  honest picture. See `linkMark`. */
  causeway: boolean;
  /** The route as one CUBIC in the SAME frame as `groups` and `nodes`: `a` and `b` are
   *  the two ports, on their regions' coastlines; `c1` and `c2` are the control points,
   *  each pushed clear of the regions its own half of the run would otherwise have
   *  crossed. Two control points rather than the single quadratic one this started as:
   *  a quadratic can only bulge one way, so it cannot get past regions lying on opposite
   *  sides of the run, and it has to buy clearance at its busy end by swinging the quiet
   *  end just as far out. A cubic bends each half on its own. The renderer splits it at
   *  the midpoint so each half can carry a colour. */
  a: { x: number; y: number };
  c1: { x: number; y: number };
  c2: { x: number; y: number };
  b: { x: number; y: number };
  /** Where a ROAD changes colour: the frontier between the two territories it crosses,
   *  which is the thing the change is about. Its own point rather than the mark's midpoint
   *  because the two are not the same — the ground has the last word at each end (see
   *  reachInto), so a road with more room on one side than the other met its two colours
   *  somewhere inside one of the two regions, saying the border was there. Falls back to
   *  the midpoint where there is no frontier under the mark at all, which is every lane
   *  (whose halves divide open water) and a bridge floating in ground neither end holds. */
  seam: { x: number; y: number };
  /** Each end's OWN region tint, or null for a plain node end. The renderer paints each
   *  half in the OTHER end's colour — see MapBlob — so these stay named for where they
   *  come from rather than for where they get used. */
  fromTint: string | null;
  toTint: string | null;
  /** Layout-unit bbox of the curve's hull, for the same on-screen test `edgeBounds` gets. */
  bounds: { x0: number; y0: number; x1: number; y1: number };
}

export interface GraphDetail {
  /** The graph as authored — NOT the view graph the layout ran on. deriveViewGraph
   *  rewrites parents, empties children/members and zeroes depth, which is right for a
   *  layout and useless to the details panel: NodePane renders its link rows from real
   *  parents and children, and GroupDivider from real members. The panel reads here. */
  graph: Graph;
  /** The document the graph was parsed from. Held because the quiz's authoring loop asks
   *  for a prompt built against the source text; it discloses nothing the parsed `graph`
   *  above doesn't already, so the privacy story is unchanged. */
  yaml: string;
  /** The whole graph's outline in the same frame as `nodes` — drawn instead of the
   *  cached MapEntry.path once detail arrives, so zooming in doesn't morph the blob
   *  into a differently-derived shape underneath the reader. */
  outline: string;
  groups: DetailGroup[];
  /** Links between the regions above, drawn with them. */
  groupLinks: DetailGroupLink[];
  nodes: DetailNode[];
  /** Edges ready to draw, in the layout's PRE-rotation frame — they must be rendered
   *  inside `rotateTransform` to line up with `nodes` (see layoutDAG.ts's LayoutResult:
   *  the lattice bakes its rotation into node positions but not into edge geometry). */
  edges: RenderedEdge[];
  /** Which two nodes each of `edges` joins, index for index. `RenderedEdge` carries the
   *  geometry but not the identities, and the map needs them to darken what comes in and
   *  goes out of the node whose card is open. */
  edgeEnds: { from: string; to: string }[];
  /** Index for index with `edges`: whether the edge's strongest kind is a weak one (a
   *  type, an import, a name in a comment), which the map draws fainter. */
  edgeWeak: boolean[];
  /** Each edge's bounding box, index for index with `edges`, in the SAME frame as
   *  `nodes` — that is, with the layout's rotation already applied, even though the edge
   *  geometry itself is drawn on the other side of it.
   *
   *  Here so the map can decide whether an edge is on screen without measuring anything:
   *  at reading zoom a graph has an order of magnitude more edges in it than the viewport
   *  can hold, and the cheapest edge is the one that is never drawn. Computed once, when
   *  the detail is built, because it never changes afterwards. */
  edgeBounds: { x0: number; y0: number; x1: number; y1: number }[];
  /** Indices into `edges`, quietest first. Left over from the road-style renderer, where
   *  paint order decided which line broke at a crossing; the wash is one colour at one
   *  alpha, so it composites the same way round either way. Kept because it is a cheap,
   *  stable ordering and costs nothing to carry. */
  edgeOrder: number[];
  /** The wrapper `edges` needs, or "" when the layout baked no rotation. */
  rotateTransform: string;
  /** Layout-unit bbox of everything above, for fitting the detail into the footprint
   *  the map already assigned this graph. */
  bounds: { x0: number; y0: number; x1: number; y1: number };
  /** Node disc radius in layout units — GraphView's own NODE_RADIUS. */
  nodeRadius: number;
}

/** GraphView draws nodes at r=20 in layout units; matching it keeps the map's deepest
 *  zoom and the graph you land on after clicking visually continuous. */
const NODE_RADIUS = 20;
/** Mirrors silhouette.ts's DISC_SCALE/MIN_RADIUS so a group's outline on the map hugs
 *  its members the same way the blob does.
 *
 *  This was trimmed to 0.6 once, to cut down how far a region reached into its
 *  neighbour's space — the only lever there was while regions were traced one at a time
 *  and simply drawn on top of each other. traceTerritories carves them out of one shared
 *  landmass instead, so an overlap is now impossible by construction and the radius is
 *  free to do the job it is actually for: at 0.75 of the lattice spacing a disc reaches
 *  past its diagonal neighbour (1.5 spacings across the pair, against the 1.414 the
 *  diagonal is), so every lattice-connected run of members is gap-free ground rather than
 *  a string of beads. That is most of what makes the landmass read as one piece. */
const DISC_SCALE = 0.75;
const MIN_DISC_RADIUS = 8;
/** For a group the tint cycle somehow missed — never expected, but a region with no
 *  colour at all would vanish into the landmass. */
const GROUP_FALLBACK_TINT = "#4477dd";

const NOTHING_COLLAPSED: ReadonlySet<string> = new Set();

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
const COAST_INSET = 0.03;

/** One end of a route: where it is anchored, and the union of discs (if any) it has to
 *  leave from. A region leaves from its coastline; a node leaves from its own rim. */
interface Shore {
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

type Pt = { x: number; y: number };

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
const REACH_ANGLES = Array.from({ length: REACH_STEPS }, (_, i) => (i * 2 * Math.PI) / REACH_STEPS);

/** How far the drawn coast of `shore` lies from (cx, cy) along (ux, uy) — the LAST point
 *  on the ray that is still on this shore's ground, not the first.
 *
 *  The last, because the anchor is a bounding-box centre and a bent region's is out at sea:
 *  a ray from there can cross open water, reach the region, and leave it again, and the
 *  first crossing is the near shore of a bay rather than the far coast a name should sit
 *  outside of. Zero when the ray never meets the region at all. */
function outerReach(shore: Shore, cx: number, cy: number, ux: number, uy: number): number {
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
function regionShore(g: DetailGroup): Shore {
  return {
    id: g.id, cx: g.cx, cy: g.cy, discs: g.discs, rivals: g.rivals, ground: g.ground,
    r: g.discR, tint: g.tint, nesting: g.nesting, inset: COAST_INSET, isNode: false,
  };
}

/** The rim of a single node, as a route sees it. */
function nodeShore(id: string, p: { x: number; y: number }, ground: number): Shore {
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
function landmasses(nodes: { id: string; x: number; y: number }[], r: number): Map<string, number> {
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
function linkMark(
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

/** A conservative bounding box for an SVG path, from the numbers in its `d`.
 *
 *  Every coordinate in a path — including a Bézier's control points — lies inside the
 *  box, and a Bézier is contained by the hull of its control points, so the box this
 *  returns always contains the curve. It can be larger than the true bounds; for deciding
 *  "is this on screen" that is the safe direction to be wrong in.
 *
 *  `rotate` maps the result into the node frame, since the map culls against a viewport
 *  expressed there. Applying the transform to the box's four CORNERS and re-boxing is
 *  again conservative: the rotated box contains the rotated shape. */
function rotatedPathBounds(
  d: string,
  rotate: { deg: number; cx: number; cy: number; dx: number; dy: number } | undefined,
): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const nums = d.match(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi);
  if (nums) {
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const x = Number(nums[i]);
      const y = Number(nums[i + 1]);
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (!Number.isFinite(x0)) return { x0: 0, y0: 0, x1: 0, y1: 0 };
  if (!rotate) return { x0, y0, x1, y1 };

  const rad = (rotate.deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  let rx0 = Infinity, ry0 = Infinity, rx1 = -Infinity, ry1 = -Infinity;
  for (const [px, py] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]] as const) {
    const ox = px - rotate.cx;
    const oy = py - rotate.cy;
    const x = rotate.cx + ox * cos - oy * sin + rotate.dx;
    const y = rotate.cy + ox * sin + oy * cos + rotate.dy;
    if (x < rx0) rx0 = x;
    if (x > rx1) rx1 = x;
    if (y < ry0) ry0 = y;
    if (y > ry1) ry1 = y;
  }
  return { x0: rx0, y0: ry0, x1: rx1, y1: ry1 };
}

function computeDetail(yaml: string, source: MapEntry["source"]): GraphDetail {
  const graph = parseGraph(yaml);
  // Nothing collapsed: every group becomes a box (not a node), so `view.graph` holds
  // exactly the content nodes and `view.boxes` describes the groups over them.
  const view = deriveViewGraph(graph, NOTHING_COLLAPSED);
  const layout = computeActiveLayout(view.graph);
  const spacing = computeAdaptiveOpts(view.graph, latticeAlgorithm).spacing;
  const discRadius = Math.max(MIN_DISC_RADIUS, spacing * DISC_SCALE);

  const pos = new Map(layout.layoutNodes.map((n) => [n.id, n]));

  // One partition per SCOPE — the whole graph, then the inside of any region that holds
  // regions of its own. Sibling regions divide their scope's landmass between them, and
  // a nested region divides its parent's, which is why ownership inside a scope is read
  // at that scope's own level of the group path rather than globally: at the top level a
  // node in Inner-inside-Outer belongs to Outer, and only inside Outer does it belong to
  // Inner. Partitioning the whole graph at once instead would have an inner region carve
  // a hole out of the parent that contains it.
  const scopes: { level: number; parent: string | null }[] = [
    { level: 0, parent: null },
    ...view.boxes.map((b) => ({ level: b.nesting + 1, parent: b.groupId })),
  ];
  const outlines = new Map<string, Outline>();
  // Everything a region shares its scope with that isn't its own — what its coastline was
  // cut against, and what the sea lanes need to find that coastline again (see Shore).
  const rivals = new Map<string, { x: number; y: number }[]>();
  let whole: Outline | null = null;

  for (const scope of scopes) {
    // EVERY node, in every scope — not just the ones inside it. A node outside the scope
    // claims its own ground as nobody's, which is what stops an inner region from
    // spilling over the far side of a border its own parent stops at: the parent was cut
    // against its siblings' discs, and the child has to be cut against the same discs or
    // it reaches past the coast it is supposed to be drawn inside.
    const claims: OwnedEntity[] = [];
    const outsiders: OwnedEntity[] = [];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of layout.layoutNodes) {
      const path = graph.nodes[n.id]?.groupPath;
      if (scope.parent !== null && path?.[scope.level - 1] !== scope.parent) {
        outsiders.push({ x: n.x, y: n.y, r: discRadius, owner: null });
        continue;
      }
      claims.push({ x: n.x, y: n.y, r: discRadius, owner: path?.[scope.level] ?? null });
      x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y);
      x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y);
    }
    // Only the outsiders near enough to argue. One further off than this can never hold
    // ground inside the scope — something closer always does — and carrying it would
    // stretch the sampling grid across the whole graph to resolve one small region.
    const near = discRadius * 3;
    const members = claims.concat(
      outsiders.filter((o) => o.x > x0 - near && o.x < x1 + near && o.y > y0 - near && o.y < y1 + near),
    );
    if (members.length === 0) continue;
    // A region with no regions inside it has nothing to divide; its own outline came from
    // the scope above, where it was one of the claimants.
    if (scope.parent !== null && !members.some((m) => m.owner !== null)) continue;

    const carved = traceTerritories(members, discRadius);
    if (scope.level === 0) whole = carved.land;
    for (const [groupId, outline] of carved.regions) {
      outlines.set(groupId, outline);
      rivals.set(groupId, members.filter((m) => m.owner !== groupId).map((m) => ({ x: m.x, y: m.y })));
    }
  }

  // Every region, nested ones included. An inner outline drawn on empty ground reads as a
  // second, mysterious shape — which is why the map used to skip them — so `nesting`
  // rides along and the renderer holds the inner ones back until the members that make
  // them read as containment are on screen too.
  // Never hand a group the same tint the map already draws this graph's own ground in —
  // GROUP_TINTS' first few entries are exactly the SOURCE_TINT palette (the group palette
  // grew out of it), so without this a device graph's own most-likely-picked group colour
  // is the identical blue its landmass is already washed in.
  const tints = familyTints(graph, SOURCE_TINT[source]);
  const hatches = groupHatchAngles(graph);
  // Which island every member stands on, so a link can be asked the only question that
  // decides its mark: could you walk it?
  const ground = landmasses(layout.layoutNodes, discRadius);
  const groups: DetailGroup[] = [];
  for (const box of view.boxes) {
    const members = box.memberIds.map((id) => pos.get(id)).filter((p) => p !== undefined);
    if (members.length === 0) continue;
    const outline = outlines.get(box.groupId);
    if (!outline?.path) continue;
    const cx = (outline.bounds.x0 + outline.bounds.x1) / 2;
    const cy = (outline.bounds.y0 + outline.bounds.y1) / 2;
    const discs = members.map((p) => ({ x: p.x, y: p.y }));
    const groupRivals = rivals.get(box.groupId) ?? [];
    const coast: Shore = {
      id: box.groupId, cx, cy, discs, rivals: groupRivals, ground: [],
      r: discRadius, tint: null, nesting: box.nesting, inset: COAST_INSET, isNode: false,
    };
    groups.push({
      id: box.groupId,
      nesting: box.nesting,
      discs,
      rivals: groupRivals,
      ground: [...new Set(members.map((p) => ground.get(p.id) ?? -1))],
      discR: discRadius,
      reach: REACH_ANGLES.map((a) => outerReach(coast, cx, cy, Math.cos(a), Math.sin(a))),
      // shortTitle is what the rest of the app uses wherever a group name has to be
      // compact, and a map label is exactly that case.
      title: box.shortTitle || box.title,
      path: outline.path,
      cx,
      cy,
      size: Math.max(outline.bounds.x1 - outline.bounds.x0, outline.bounds.y1 - outline.bounds.y0),
      tint: tints.get(box.groupId) ?? GROUP_FALLBACK_TINT,
      hatch: hatches.get(box.groupId) ?? null,
      bounds: outline.bounds,
    });
  }

  // Every authored edge with a region at one end (see DetailGroupLink), drawn as a route
  // between two coasts. Membership is skipped in both directions: a node inside a region
  // that also names it as a parent is still inside it, and a route from a place to its
  // own interior says nothing.
  const drawnRegions = new Map(groups.map((g) => [g.id, g]));
  const inRegion = (nodeId: string, regionId: string) =>
    (graph.nodes[nodeId]?.groupPath ?? []).includes(regionId);

  const groupLinks: DetailGroupLink[] = [];
  // The whole landmass as one shore: every member's disc, no ownership. This is what a
  // sea lane has to stay off — all of it, not merely the regions it isn't joining, which
  // is what a lane used to be routed around and is why one could cross the ground between
  // two regions without ever being told it had.
  const land: Shore = {
    id: "", cx: 0, cy: 0, discs: layout.layoutNodes.map((n) => ({ x: n.x, y: n.y })),
    rivals: [], ground: [], r: discRadius, tint: null, nesting: 0, inset: 0, isNode: false,
  };
  const nodePoints: Pt[] = layout.layoutNodes.map((n) => ({ x: n.x, y: n.y }));
  /** The graph's own edges as segments in the NODE frame, which is the frame a road is
   *  placed in — so that a road can step out from under them the way it already steps out
   *  from under another road.
   *
   *  Built from the rotated node positions rather than from the rendered edge geometry,
   *  which lives on the other side of the layout's rotation (see GraphDetail.edges). It is
   *  the same line either way: renderWashEdges draws a straight ribbon between the two
   *  nodes, and a rotation takes a straight line to the straight line between the rotated
   *  ends. Trimming at the rims is skipped — a road that ends on a node's disc is already
   *  answering to ROAD_ON_NODE. */
  const edgeLines: Pt[][] = [];
  for (const e of layout.edges) {
    const from = pos.get(e.from);
    const to = pos.get(e.to);
    if (!from || !to) continue;
    // Trimmed at both rims, exactly as the drawn ribbon is: an edge's last NODE_RADIUS at
    // each end is under the disc and has no ink on it, and a road reaching into a region
    // ends near enough to a member's centre to keep bumping into that phantom stub — for
    // which it is already paying ROAD_ON_NODE.
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.hypot(dx, dy);
    if (!(len > 2 * NODE_RADIUS)) continue;
    const ux = (dx / len) * NODE_RADIUS;
    const uy = (dy / len) * NODE_RADIUS;
    edgeLines.push([{ x: from.x + ux, y: from.y + uy }, { x: to.x - ux, y: to.y - uy }]);
  }
  /** Every mark already placed, so the next one can step out from under it. */
  const drawn: Pt[][] = [];
  /** Ground belongs to whichever member stands nearest — the same equal-radius division
   *  traceTerritories carves the outlines by — so a point is on a THIRD region's ground when
   *  its nearest member, within a disc radius, sits in a region that is neither end, inside
   *  neither end, and not one of the regions containing an end (a link between two
   *  subregions runs over their common parent's ground by right). Ungrouped ground belongs
   *  to nobody and is fair game. */
  const foreignFor = (from: Shore, to: Shore) => {
    const ends = new Set([from.id, to.id]);
    const around = new Set([...(graph.nodes[from.id]?.groupPath ?? []), ...(graph.nodes[to.id]?.groupPath ?? [])]);
    return (x: number, y: number): boolean => {
      let nearest: string | null = null;
      let best = discRadius;
      for (const n of layout.layoutNodes) {
        const d = Math.hypot(n.x - x, n.y - y);
        if (d < best) { best = d; nearest = n.id; }
      }
      if (nearest === null || ends.has(nearest)) return false;
      const path = graph.nodes[nearest]?.groupPath ?? [];
      if (path.length === 0 || path.some((g) => ends.has(g))) return false;
      return !around.has(path[path.length - 1]);
    };
  };
  const addLink = (from: Shore, to: Shore) => {
    const mark = linkMark(from, to, land, nodePoints, edgeLines, drawn, foreignFor(from, to));
    if (mark) groupLinks.push(mark);
  };

  for (const region of groups) {
    for (const pid of graph.nodes[region.id]?.parents ?? []) {
      if (pid === region.id) continue;
      const parentRegion = drawnRegions.get(pid);
      if (parentRegion) {
        addLink(regionShore(parentRegion), regionShore(region));
        continue;
      }
      // A region built on a lone node. Its own members are inside it, not below it.
      const p = pos.get(pid);
      if (p && !inRegion(pid, region.id)) addLink(nodeShore(pid, p, ground.get(pid) ?? -1), regionShore(region));
    }
  }
  // The other direction: a content node built on a whole region.
  for (const n of layout.layoutNodes) {
    for (const pid of graph.nodes[n.id]?.parents ?? []) {
      const parentRegion = drawnRegions.get(pid);
      if (parentRegion && !inRegion(n.id, pid)) {
        addLink(regionShore(parentRegion), nodeShore(n.id, n, ground.get(n.id) ?? -1));
      }
    }
  }

  const edges = renderWashEdges(layout.edges, NODE_RADIUS);
  const edgeEnds = layout.edges.map((e) => ({ from: e.from, to: e.to }));
  const strongest = (child: string, parent: string) => graph.nodes[child]?.parentRels?.[parent]?.[0];
  const edgeWeak = edgeEnds.map(({ from, to }) => {
    const rel = strongest(to, from) ?? strongest(from, to);
    return !!rel && !!REL_STYLES[rel].weak;
  });
  const edgeBounds = edges.map((e) => rotatedPathBounds(e.ribbon || e.d, layout.rotate));
  const edgeOrder = edges.map((_, i) => i).sort((a, b) => edges[a].weight - edges[b].weight);

  const nodes: DetailNode[] = layout.layoutNodes.map((n) => ({
    id: n.id,
    title: view.graph.nodes[n.id]?.shortTitle || view.graph.nodes[n.id]?.title || "",
    emoji: view.graph.nodes[n.id]?.emoji ?? "",
    x: n.x,
    y: n.y,
  }));

  // Fall back to the node extent when the trace found no loop (a single node, say) —
  // an empty bbox would divide by zero in the caller's fit.
  const bounds = whole?.path
    ? whole.bounds
    : {
        x0: Math.min(...nodes.map((n) => n.x)) - discRadius,
        y0: Math.min(...nodes.map((n) => n.y)) - discRadius,
        x1: Math.max(...nodes.map((n) => n.x)) + discRadius,
        y1: Math.max(...nodes.map((n) => n.y)) + discRadius,
      };

  groups.sort((a, b) => b.size - a.size); // biggest first — the order labels get placed in
  return {
    graph,
    yaml,
    outline: whole?.path ?? "",
    groups,
    groupLinks,
    nodes,
    edges,
    edgeEnds,
    edgeWeak,
    edgeBounds,
    edgeOrder,
    rotateTransform: layout.rotate?.transform ?? "",
    bounds,
    nodeRadius: NODE_RADIUS,
  };
}

/** Searchable nodes per graph — titles and prose. Populated either on its own
 *  (requestNodeIndex) or as a by-product of a full detail, which has already parsed
 *  everything it needs. */
function indexNodes(graph: Graph): IndexedNode[] {
  const out: IndexedNode[] = [];
  for (const n of Object.values(graph.nodes)) {
    // Groups are containers, not places: the map draws no node for one, so a search hit
    // on a group would have nothing to fly to. A graph's regions are reachable from its
    // card instead.
    if (n.isGroup) continue;
    const text = plainish(n.content);
    out.push({ id: n.id, title: n.shortTitle || n.title, emoji: n.emoji, text, lower: text.toLowerCase() });
  }
  return out;
}

const cache = new Map<string, GraphDetail>();
const index = new Map<string, IndexedNode[]>();
const inFlight = new Set<string>();
const indexInFlight = new Set<string>();
/** Ids whose load failed — remembered so a broken graph isn't re-fetched on every
 *  wheel tick for the rest of the session. */
const failed = new Set<string>();
const queue: { entry: MapEntry; want: "detail" | "index"; onReady: (id: string) => void }[] = [];
let active = 0;

/** Small enough that panning around at high zoom doesn't fire a burst of decrypts,
 *  large enough that a screenful of graphs fills in without visible serialization. */
const CONCURRENCY = 3;

export function getDetail(id: string): GraphDetail | null {
  return cache.get(id) ?? null;
}

/** This graph's searchable nodes, or null if they haven't been fetched yet. */
export function getNodeIndex(id: string): IndexedNode[] | null {
  return index.get(id) ?? null;
}

/** Whether this graph's searchable nodes are as loaded as they will ever get — indexed, or
 *  known-unreachable. What tells the search box whether an empty result is "nothing
 *  matched" or "still looking". */
export function nodeIndexSettled(id: string): boolean {
  return index.has(id) || cache.has(id) || failed.has(id);
}

async function fetchYaml(entry: MapEntry): Promise<string | null> {
  return loadLocalGraph(entry.id);
}

function pump(): void {
  while (active < CONCURRENCY && queue.length > 0) {
    const { entry, want, onReady } = queue.shift()!;
    active++;
    void (async () => {
      try {
        const yaml = await fetchYaml(entry);
        if (yaml === null) {
          failed.add(entry.id);
        } else if (want === "detail") {
          const detail = computeDetail(yaml, entry.source);
          cache.set(entry.id, detail);
          // Free: the parse this needed is the same parse the index would have done.
          index.set(entry.id, indexNodes(detail.graph));
        } else {
          index.set(entry.id, indexNodes(parseGraph(yaml)));
        }
      } catch {
        // Expired, deleted, offline, or unparseable — the blob keeps rendering, which
        // is a fine floor. Marked failed so we don't retry it every frame.
        failed.add(entry.id);
      } finally {
        active--;
        (want === "detail" ? inFlight : indexInFlight).delete(entry.id);
        onReady(entry.id);
        pump();
      }
    })();
  }
}

/** Ensures `entry`'s detail is loading (or already loaded); `onReady` fires once when
 *  this particular request settles, success or not. Safe to call every frame — repeat
 *  calls for an id that's cached, in flight, or known-broken are no-ops. */
export function requestDetail(entry: MapEntry, onReady: (id: string) => void): void {
  if (cache.has(entry.id) || inFlight.has(entry.id) || failed.has(entry.id)) return;
  inFlight.add(entry.id);
  queue.push({ entry, want: "detail", onReady });
  pump();
}

/** Ensures `entry`'s node titles are loading (or already loaded). Same contract as
 *  requestDetail, and the same fetch — only the compute differs, which is the whole
 *  point: parsing a graph for its titles is ~0.2ms where a full detail is 4-110ms, and
 *  search fans this out across every graph on the map at once.
 *
 *  Skipped when a full detail is already on its way, since that fills the index too. The
 *  reverse isn't true — a detail requested while an index is in flight refetches rather
 *  than waiting, because the detail is what a reader is actually being made to wait for. */
export function requestNodeIndex(entry: MapEntry, onReady: (id: string) => void): void {
  if (index.has(entry.id) || cache.has(entry.id)) return;
  if (indexInFlight.has(entry.id) || inFlight.has(entry.id) || failed.has(entry.id)) return;
  indexInFlight.add(entry.id);
  queue.push({ entry, want: "index", onReady });
  pump();
}

/** Drops everything on a viewer change — a logout must not leave the previous account's
 *  node labels sitting in memory. In-flight loads are left to settle into a cache that
 *  the new render pass simply won't ask for; their ids are already out of `entries`. */
export function clearDetail(): void {
  cache.clear();
  index.clear();
  failed.clear();
  // Queued ids never reach pump's `finally`, so they have to be released here — leaving
  // one in `inFlight` would make requestDetail skip it for the life of the tab, and that
  // graph would never show its interior again.
  for (const q of queue) (q.want === "detail" ? inFlight : indexInFlight).delete(q.entry.id);
  queue.length = 0;
}
