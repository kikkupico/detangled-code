// What the map draws inside a graph, worked out once from its document: where every node
// stands, each region's outline, the edges between nodes and the marks between regions.
// Pure, and slow enough (milliseconds to a tenth of a second) that graphDetail.ts keeps
// the result.
import { foldedParents } from "./classUses";
import { deriveViewGraph, familyTints, groupHatchAngles } from "./viewGraph";
import { LAND_TINT } from "./mapGeometry";
import { parseGraph } from "./parseGraph";
import { computeActiveLayout } from "./algorithms/computeLayout";
import { computeAdaptiveOpts } from "./algorithms/adaptive";
import { latticeAlgorithm } from "./algorithms/squareLattice";
import { traceTerritories, type OwnedEntity, type Outline } from "./algorithms/silhouette";
import { renderWashEdges, type RenderedEdge } from "./edgeRender";
import {
  COAST_INSET, landmasses, linkMark, NODE_RADIUS, nodeShore, outerReach, REACH_ANGLES, regionShore,
  type Pt, type Shore,
} from "./graphRoads";
import type { Graph } from "./types";
import { REL_STYLES } from "./edgeRelStyles";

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
   *  layout and useless to the details panel: NodePane and MapDetails read real
   *  parents, children and members. The panel reads here. */
  graph: Graph;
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
  /** Parallel to `edges`: this one repeats a class use another edge already draws (see
   *  classUses.ts), and shows only while the member it leads to is selected. */
  edgeFolded: boolean[];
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

export function computeDetail(yaml: string): GraphDetail {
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
  // GROUP_TINTS' first few entries are where LAND_TINT came from (the group palette
  // grew out of it), so without this a device graph's own most-likely-picked group colour
  // is the identical blue its landmass is already washed in.
  const tints = familyTints(graph, LAND_TINT);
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
  const folded = new Map(Object.values(graph.nodes).map((n) => [n.id, foldedParents(graph, n)]));
  const edgeFolded = edgeEnds.map(({ from, to }) => folded.get(to)?.has(from) ?? false);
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
    : nodes.length === 0
      ? { x0: -discRadius, y0: -discRadius, x1: discRadius, y1: discRadius } // nothing in it: a range with no changes
      : {
        x0: Math.min(...nodes.map((n) => n.x)) - discRadius,
        y0: Math.min(...nodes.map((n) => n.y)) - discRadius,
        x1: Math.max(...nodes.map((n) => n.x)) + discRadius,
        y1: Math.max(...nodes.map((n) => n.y)) + discRadius,
      };

  groups.sort((a, b) => b.size - a.size); // biggest first — the order labels get placed in
  return {
    graph,
    outline: whole?.path ?? "",
    groups,
    groupLinks,
    nodes,
    edges,
    edgeEnds,
    edgeWeak,
    edgeFolded,
    edgeBounds,
    edgeOrder,
    rotateTransform: layout.rotate?.transform ?? "",
    bounds,
    nodeRadius: NODE_RADIUS,
  };
}
