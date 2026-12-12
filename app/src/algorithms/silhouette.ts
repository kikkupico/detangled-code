import type { Graph, GraphNode } from "../types";
import { computeActiveLayout } from "./computeLayout";
import { computeAdaptiveOpts } from "./adaptive";
import { latticeAlgorithm } from "./squareLattice";

/**
 * A group's (or a whole graph's) characteristic shape: the outline its members form
 * when laid out on their own, independent of where the group currently sits inside a
 * larger graph. The lattice layout recenters its whole packed bounding box on every
 * relayout (see squareLattice.ts), so a member's live position inside the full graph
 * can't be reused in isolation as "this group's shape" — this is computed from an
 * isolated sub-layout instead, which makes it cacheable per group id and independent
 * of collapse state elsewhere in the graph.
 */
export interface Silhouette {
  /** SVG path data, normalized: the longer bbox axis maps to length 1, centered at the
   *  origin. May contain multiple "M...Z" subpaths — a group whose members split into
   *  disconnected clusters renders as separate lobes, not one shape stretched to cover
   *  the gap. Consumers scale by one factor and translate to place it. */
  path: string;
  /** Longer pre-normalization bbox axis, in the subgraph's own layout units — usable
   *  as a rough apparent-on-screen-size proxy (multiply by a camera's scale) without
   *  redoing bbox math per frame. NOT a stable measurement across two different
   *  layouts: the isolated subgraph and whatever it gets embedded in can each get a
   *  different adaptive lattice spacing (computeAdaptiveOpts scales with graph shape),
   *  and the lattice's fixed -45° rotation tends to square off any shape's
   *  axis-aligned bbox regardless of how elongated it actually is (a straight run of
   *  nodes becomes a diagonal, whose bbox width ends up close to its height). Treat
   *  this as "big enough to be worth revealing," not a precise size. */
  span: number;
  /** This group's own direct members only (GraphNode.members, one nesting level) —
   *  NOT the transitive descendant count. Use transitiveMemberCount() for a "how much
   *  does this actually contain" measure (e.g. to size an icon by contained content);
   *  viewGraph.ts's pillCounts is the equivalent for the already-rendered pill label. */
  nodeCount: number;
  hasMultipleComponents: boolean;
}

const EMPTY_SILHOUETTE: Silhouette = { path: "", span: 0, nodeCount: 0, hasMultipleComponents: false };

/** Fraction of the graph's own adaptive lattice spacing a member's disc extends to —
 *  large enough that neighbors merge into one lobe, small enough that isolated members
 *  still read as individual bulges rather than one blob per row. */
const DISC_SCALE = 0.75;
const MIN_RADIUS = 8;
/** Grid resolution cap (cells along the longer bbox axis) — bounds cost on large graphs.
 *  As fine as TERRITORY_GRID_MAX, which the same graph is traced with once it is zoomed
 *  into: at a coarser cap a long graph gets too few cells per disc, and a row of dots
 *  collapses into a spike. */
const GRID_MAX = 512;
/** Minimum cells across one disc's diameter. A coarse grid relative to a disc's
 *  curvature produces spurious saddle-ambiguous cells even for a single smooth
 *  circle — cutting a clean boundary into several small fragments instead of one
 *  loop — so this needs to stay generous even though it costs more grid points. */
const MIN_CELLS_PER_DISC = 10;
/** How aggressively near-collinear polygon points get pruned, as a fraction of the
 *  disc radius — the closing smoothing pass rounds corners regardless, so this only
 *  needs to keep path size sane, not preserve exact vertices. */
const SIMPLIFY_FACTOR = 0.15;

interface Pt {
  x: number;
  y: number;
}
interface Entity extends Pt {
  r: number;
}

/**
 * The graph made of exactly `groupId`'s direct members (one nesting level —
 * `GraphNode.members` is already the direct-children index `computeMembership`
 * builds) plus the edges among them, mirroring how `splitIntoComponents` filters a
 * subgraph. A member that's itself a group stays as a single node here — its own
 * descendants belong to a separate, deeper silhouette (see computeAllGroupSilhouettes).
 */
export function buildGroupSubgraph(graph: Graph, groupId: string): Graph {
  const ids = graph.nodes[groupId]?.members ?? [];
  const idSet = new Set(ids);
  // Mirrors splitIntoComponents: re-normalize depth to start at 0 so a group's
  // members sitting deep in the outer graph don't carry that offset into their own
  // isolated layout (streams.ts groups nodes into lanes by raw depth).
  let minDepth = Infinity;
  for (const id of ids) minDepth = Math.min(minDepth, graph.nodes[id].depth);
  if (!isFinite(minDepth)) minDepth = 0;

  const nodes: Record<string, GraphNode> = {};
  for (const id of ids) {
    const orig = graph.nodes[id];
    nodes[id] = {
      ...orig,
      parents: orig.parents.filter((p) => idSet.has(p)),
      children: orig.children.filter((c) => idSet.has(c)),
      depth: orig.depth - minDepth,
      // Cleared: an outer ancestor's id surviving in a sibling-only subgraph would
      // make components.ts's cluster-seeding link unrelated siblings that merely
      // shared a grandparent group, which this isolated one-level slice never renders.
      group: undefined,
      groupPath: undefined,
    };
  }
  const roots = ids.filter((id) => nodes[id].parents.length === 0);
  const leaves = ids.filter((id) => nodes[id].children.length === 0);
  return { meta: graph.meta, nodes, roots, leaves };
}

/** Every id transitively contained in `groupId` (its direct members, plus every
 *  descendant of any member that's itself a subgroup) — a "how much does this
 *  actually contain" measure, unlike Silhouette.nodeCount which stops at one level. */
export function transitiveMemberCount(graph: Graph, groupId: string, seen: Set<string> = new Set()): number {
  if (seen.has(groupId)) return 0;
  seen.add(groupId);
  let count = 0;
  for (const id of graph.nodes[groupId]?.members ?? []) {
    count += 1;
    const n = graph.nodes[id];
    if (n?.isGroup && n.members.length > 0) count += transitiveMemberCount(graph, id, seen);
  }
  return count;
}

/** Nearest point on segment a-b to p, and the distance to it. */
function pointSegmentDistance(p: Pt, a: Pt, b: Pt): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  if (len2 < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2));
  return Math.hypot(p.x - (a.x + t * abx), p.y - (a.y + t * aby));
}

/** Iteratively drops points that sit within `epsilon` of the chord between their
 *  neighbors — a few passes of collinearity pruning on a closed loop. Not exact
 *  Douglas-Peucker (that needs an anchor pair to split a closed loop into two open
 *  chains); this is simpler and sufficient since the smoothing pass that consumes
 *  the result rounds every remaining vertex into a curve anyway. */
function decimateLoop(points: Pt[], epsilon: number): Pt[] {
  let cur = points;
  for (let pass = 0; pass < 4 && cur.length > 4; pass++) {
    const n = cur.length;
    const next = cur.filter((p, i) => {
      const prev = cur[(i - 1 + n) % n];
      const nextPt = cur[(i + 1) % n];
      return pointSegmentDistance(p, prev, nextPt) > epsilon;
    });
    if (next.length < 3 || next.length === cur.length) break;
    cur = next;
  }
  return cur;
}

/** Closed organic outline through a polygon's vertices: a smoothed loop that curves
 *  through each edge's midpoint using the original vertices as control points — the
 *  same idiom GraphView's per-row group blobs use, generalized to an arbitrary
 *  polygon instead of a fixed set of row-capsule corners. */
function smoothClosedPath(points: Pt[]): string {
  const dedup = points.filter((p, i) => {
    const prev = points[(i - 1 + points.length) % points.length];
    return Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-6;
  });
  if (dedup.length < 3) return "";
  const n = dedup.length;
  const num = (v: number) => Math.round(v * 1000) / 1000;
  const mid = (a: Pt, b: Pt) => `${num((a.x + b.x) / 2)} ${num((a.y + b.y) / 2)}`;
  let d = `M ${mid(dedup[n - 1], dedup[0])}`;
  for (let i = 0; i < n; i++) {
    d += ` Q ${num(dedup[i].x)} ${num(dedup[i].y)} ${mid(dedup[i], dedup[(i + 1) % n])}`;
  }
  return d + " Z";
}

/** The sampling lattice a field is evaluated on: (cols + 1) by (rows + 1) POINTS, not
 *  cells, covering the entities' bbox plus a margin — so the outermost ring of points is
 *  always outside every disc and no contour can run off the edge of the grid. */
interface Grid {
  minX: number;
  minY: number;
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
}

function gridFor(entities: Entity[], resolutionRadius: number, gridMax: number): Grid {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const e of entities) {
    minX = Math.min(minX, e.x - e.r);
    maxX = Math.max(maxX, e.x + e.r);
    minY = Math.min(minY, e.y - e.r);
    maxY = Math.max(maxY, e.y + e.r);
  }
  const margin = resolutionRadius * 0.5;
  minX -= margin; maxX += margin; minY -= margin; maxY += margin;
  const spanX = Math.max(1e-6, maxX - minX);
  const spanY = Math.max(1e-6, maxY - minY);
  const longer = Math.max(spanX, spanY);
  const cell = Math.max(resolutionRadius / MIN_CELLS_PER_DISC, longer / gridMax);
  const cols = Math.max(1, Math.min(gridMax, Math.ceil(spanX / cell)));
  const rows = Math.max(1, Math.min(gridMax, Math.ceil(spanY / cell)));
  return { minX, minY, cols, rows, cellW: spanX / cols, cellH: spanY / rows };
}

/** Distance to the nearest disc's boundary at every grid point near one — negative inside
 *  the union, and a large positive number further out. That sign convention is shared by
 *  every field in this file and is what `marchLoops` reads.
 *
 *  Each disc fills in only the points within two cells of its rim. The contour reads the
 *  corners of the cells it crosses and no others, so this gives the same outline as
 *  measuring every point against every disc, at a cost that follows the discs and not the
 *  area they are spread over. */
function unionField(entities: Entity[], grid: Grid): Float64Array {
  const { minX, minY, cols, rows, cellW, cellH } = grid;
  const field = new Float64Array((cols + 1) * (rows + 1)).fill(NO_RIVAL);
  const margin = 2 * Math.hypot(cellW, cellH);
  for (const e of entities) {
    const reach = e.r + margin;
    const row1 = Math.min(rows, Math.ceil((e.y + reach - minY) / cellH));
    const col1 = Math.min(cols, Math.ceil((e.x + reach - minX) / cellW));
    for (let row = Math.max(0, Math.floor((e.y - reach - minY) / cellH)); row <= row1; row++) {
      const y = minY + row * cellH;
      for (let col = Math.max(0, Math.floor((e.x - reach - minX) / cellW)); col <= col1; col++) {
        const at = row * (cols + 1) + col;
        const d = Math.hypot(minX + col * cellW - e.x, y - e.y) - e.r;
        if (d < field[at]) field[at] = d;
      }
    }
  }
  return field;
}

/**
 * Marching squares over a scalar field sampled on `grid`'s points (negative inside),
 * tracing its zero contour — handling disconnected clusters and near-collinear chains
 * natively, unlike a convex hull, which can't represent either, or blending metaballs,
 * which produce no path data to cache/hit-test. Returns one polyline per connected
 * boundary loop.
 *
 * `window` limits the march to a sub-rectangle of the grid, in point indices. A
 * territory occupies one corner of a grid shared by every region in the graph (see
 * traceTerritories), and outside its own window its field is uniformly positive and
 * crosses nothing — so without this, tracing K regions would cost K full-grid marches
 * to find one region's worth of contour.
 */
function marchLoops(
  field: Float64Array,
  grid: Grid,
  window?: { col0: number; row0: number; col1: number; row1: number },
): Pt[][] {
  const { minX, minY, cols, rows, cellW, cellH } = grid;
  const col0 = Math.max(0, window?.col0 ?? 0);
  const row0 = Math.max(0, window?.row0 ?? 0);
  const col1 = Math.min(cols, window?.col1 ?? cols);
  const row1 = Math.min(rows, window?.row1 ?? rows);
  const at = (col: number, row: number) => field[row * (cols + 1) + col];
  const lerpEdge = (ax: number, ay: number, av: number, bx: number, by: number, bv: number): Pt => {
    const t = av / (av - bv);
    return { x: ax + (bx - ax) * t, y: ay + (by - ay) * t };
  };

  const segments: [Pt, Pt][] = [];
  for (let row = row0; row < row1; row++) {
    for (let col = col0; col < col1; col++) {
      const x0 = minX + col * cellW, x1 = x0 + cellW;
      const y0 = minY + row * cellH, y1 = y0 + cellH;
      const vTL = at(col, row), vTR = at(col + 1, row), vBR = at(col + 1, row + 1), vBL = at(col, row + 1);
      const inTL = vTL < 0, inTR = vTR < 0, inBR = vBR < 0, inBL = vBL < 0;
      if (inTL === inTR && inTR === inBR && inBR === inBL) continue; // all in or all out

      // Rather than a hand-authored 16-case lookup table (easy to transpose a case and
      // hard to notice — a single flipped pairing silently fragments a real boundary
      // into many small loops), connect whichever pair of edges actually changes sign.
      // With exactly 2 crossing edges the pairing is forced and unambiguous; 4 crossing
      // edges (a diagonal saddle: opposite corners agree, adjacent corners don't) is the
      // one case with a real choice, resolved below by the cell-center's sign.
      const crossN = inTL !== inTR, crossE = inTR !== inBR, crossS = inBL !== inBR, crossW = inTL !== inBL;
      const crossCount = (crossN ? 1 : 0) + (crossE ? 1 : 0) + (crossS ? 1 : 0) + (crossW ? 1 : 0);

      if (crossCount === 2) {
        const pts: Pt[] = [];
        if (crossN) pts.push(lerpEdge(x0, y0, vTL, x1, y0, vTR));
        if (crossE) pts.push(lerpEdge(x1, y0, vTR, x1, y1, vBR));
        if (crossS) pts.push(lerpEdge(x0, y1, vBL, x1, y1, vBR));
        if (crossW) pts.push(lerpEdge(x0, y0, vTL, x0, y1, vBL));
        segments.push([pts[0], pts[1]]);
        continue;
      }
      // crossCount === 4: TL/BR agree and TR/BL agree (a diagonal saddle) — the only
      // configuration where all four edges cross.
      const N = lerpEdge(x0, y0, vTL, x1, y0, vTR);
      const E = lerpEdge(x1, y0, vTR, x1, y1, vBR);
      const S = lerpEdge(x0, y1, vBL, x1, y1, vBR);
      const W = lerpEdge(x0, y0, vTL, x0, y1, vBL);
      const center = vTL + vTR + vBR + vBL;
      // TL,BR inside: connect-through-the-middle (N-E & W-S) joins them when the center
      // is also inside; otherwise each inside corner is capped off on its own (N-W & S-E).
      // TR,BL inside is the mirror image.
      if (inTL) {
        if (center < 0) { segments.push([N, E]); segments.push([W, S]); }
        else { segments.push([N, W]); segments.push([S, E]); }
      } else {
        if (center < 0) { segments.push([N, W]); segments.push([S, E]); }
        else { segments.push([N, E]); segments.push([W, S]); }
      }
    }
  }

  return stitchSegments(segments, Math.min(cellW, cellH));
}

/** The union of a set of discs, traced as one shape: one field, one march. */
function traceLoops(entities: Entity[], discRadius: number): Pt[][] {
  if (entities.length === 0) return [];
  const grid = gridFor(entities, discRadius, GRID_MAX);
  return marchLoops(unionField(entities, grid), grid);
}

/** Chains an unordered bag of boundary segments into closed loops by matching
 *  coincident endpoints (each interior crossing point is shared by exactly the two
 *  segments on either side of it in the simple, non-saddle case). */
function stitchSegments(segments: [Pt, Pt][], minCell: number): Pt[][] {
  const precision = Math.max(1e-9, minCell / 1000);
  const key = (p: Pt) => `${Math.round(p.x / precision)}:${Math.round(p.y / precision)}`;

  const points = new Map<string, Pt>();
  const remaining = new Map<string, string[]>();
  const addHop = (ka: string, kb: string) => {
    if (!remaining.has(ka)) remaining.set(ka, []);
    remaining.get(ka)!.push(kb);
  };
  for (const [a, b] of segments) {
    const ka = key(a), kb = key(b);
    points.set(ka, a);
    points.set(kb, b);
    addHop(ka, kb);
    addHop(kb, ka);
  }

  const loops: Pt[][] = [];
  for (const startKey of [...remaining.keys()]) {
    while ((remaining.get(startKey)?.length ?? 0) > 0) {
      const loopKeys: string[] = [startKey];
      let curKey = startKey;
      let guard = segments.length * 2 + 10;
      while (guard-- > 0) {
        const opts = remaining.get(curKey);
        if (!opts || opts.length === 0) break;
        const nextKey = opts.shift()!;
        const rev = remaining.get(nextKey);
        if (rev) {
          const i = rev.indexOf(curKey);
          if (i >= 0) rev.splice(i, 1);
        }
        if (nextKey === startKey) break;
        loopKeys.push(nextKey);
        curKey = nextKey;
      }
      if (loopKeys.length >= 3) loops.push(loopKeys.map((k) => points.get(k)!));
    }
  }
  return loops;
}

export interface Outline {
  /** SVG path data in the SAME coordinate space as the input entities — unlike
   *  Silhouette.path, this is not normalized/re-centered, so it can be drawn directly
   *  in place over a live layout (e.g. an expanded group rendered where its members
   *  actually sit), the way the old blobPath()/BlobRow row-hugging outline was. */
  path: string;
  bounds: { x0: number; y0: number; x1: number; y1: number };
  hasMultipleComponents: boolean;
}

const EMPTY_OUTLINE: Outline = { path: "", bounds: { x0: 0, y0: 0, x1: 0, y1: 0 }, hasMultipleComponents: false };

/**
 * The shared geometry core behind both Silhouette (an isolated, cacheable, normalized
 * shape for an icon) and any caller that already has real positions to hug in place
 * (e.g. an expanded group's actual members in the live layout) — traces a real
 * union-of-discs outline via marching squares, handling disconnected clusters and
 * near-collinear chains natively, unlike a convex hull or blending metaballs (see
 * traceLoops' own comment for why). `resolutionRadius` only sizes the sampling grid
 * (see MIN_CELLS_PER_DISC) — pass the smallest entity radius present so fine features
 * stay resolved even if some entities (e.g. a subgroup standing in for its own
 * members) use a much larger radius.
 */
/** Traced, decimated boundary loops plus their combined bounds — the shared step
 *  between traceOutline (renders them as-is) and computeSilhouette (re-centers and
 *  normalizes them before rendering), so neither the marching squares nor the
 *  decimation pass runs twice for the same entities. */
function computeLoops(entities: Entity[], resolutionRadius: number): { loops: Pt[][]; bounds: { x0: number; y0: number; x1: number; y1: number } } | null {
  if (entities.length === 0) return null;
  const rawLoops = traceLoops(entities, resolutionRadius);
  if (rawLoops.length === 0) return null;

  const epsilon = resolutionRadius * SIMPLIFY_FACTOR;
  const loops = rawLoops.map((loop) => decimateLoop(loop, epsilon)).filter((loop) => loop.length >= 3);
  if (loops.length === 0) return null;

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const loop of loops) {
    for (const p of loop) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
  }
  return { loops, bounds: { x0: minX, y0: minY, x1: maxX, y1: maxY } };
}

export function traceOutline(entities: Entity[], resolutionRadius: number): Outline {
  if (entities.length === 0) return EMPTY_OUTLINE;
  return outlineFrom(traceLoops(entities, resolutionRadius), resolutionRadius) ?? EMPTY_OUTLINE;
}

/** A member disc plus the region that claims it. `owner` is null for a node that sits in
 *  no region at this level — it still competes for ground, so a region can't claim the
 *  land around a neighbour that isn't in it, but no outline is traced for it. */
export interface OwnedEntity extends Entity {
  owner: string | null;
}

export interface Territories {
  /** The whole scope's landmass: the union of every disc with its enclosed water filled
   *  in. Drawn instead of a separate traceOutline of the same entities — a coastline
   *  traced from a different mask than the regions inside it lets a filled-in region
   *  bulge past its own island. */
  land: Outline;
  /** One outline per owner, keyed by owner id. Together they tile `land` exactly: no
   *  overlaps, and no seams between neighbours. */
  regions: Map<string, Outline>;
}

const EMPTY_TERRITORIES: Territories = { land: EMPTY_OUTLINE, regions: new Map() };

/** Stands in for "no rival within reach" in the ownership field. Finite, not Infinity:
 *  a lone region on an island has no rival anywhere, and Infinity would turn the margin
 *  arithmetic below into NaN and the path with it. */
const NO_RIVAL = 1e9;

/** How far past its own rim a disc is allowed to argue for ground it might own, as a
 *  multiple of its radius. Every point a disc can win is within `r` of it (past that it
 *  is at sea, and the landmass field decides), so this only has to cover that plus room
 *  for the contour to interpolate smoothly across it. Bounding the reach is what keeps
 *  the cost of the shared grid proportional to the number of members rather than to the
 *  area of the graph they are spread over. */
const CLAIM_REACH = 2;

/** Cells along the longer axis, for the one grid every region in a graph shares. Higher
 *  than GRID_MAX: this grid spans a whole graph rather than one group, and every region
 *  is traced on it, so the resolution each region gets is what this cap decides.
 *  Affordable because CLAIM_REACH bounds the fill and `window` bounds each march. */
const TERRITORY_GRID_MAX = 512;

/**
 * Every region's outline, carved out of one shared landmass so that they tile it.
 *
 * Each grid point is claimed by whichever disc reaches deepest into it, so two regions
 * meet on the bisector of their nearest members — the overlap they used to share is
 * halved between them, and each half goes to the disc that is closer. Neighbours are
 * traced from a single field on a single grid, so a shared border is one line: both
 * sides interpolate the same crossing on the same cell edge, then decimate and smooth it
 * with passes that are symmetric under reversal, and the two coastlines come out on top
 * of each other rather than a hair apart.
 *
 * Water fully enclosed by land is filled before anything is traced, so a ring of members
 * reads as one piece of ground rather than a lagoon nobody can name. Only ENCLOSED water:
 * a bay open to the sea is a real feature of the shape, and a group whose members fall
 * into two clusters still reads as two lobes (silhouette.ts's own promise) because the
 * water between them reaches the edge of the grid.
 */
export function traceTerritories(entities: OwnedEntity[], resolutionRadius: number): Territories {
  if (entities.length === 0) return EMPTY_TERRITORIES;

  const grid = gridFor(entities, resolutionRadius, TERRITORY_GRID_MAX);
  const { minX, minY, cols, rows, cellW, cellH } = grid;
  const stride = cols + 1;
  const count = stride * (rows + 1);

  // Owners are compared by index in the fill loop, which runs over every point within
  // every disc's reach; 0 is "no region here" — the ground around an ungrouped member,
  // which is nobody's territory but is still nobody else's to claim.
  const ownerIds: (string | null)[] = [null];
  const ownerIndex = new Map<string, number>();
  for (const e of entities) {
    if (e.owner === null || ownerIndex.has(e.owner)) continue;
    ownerIndex.set(e.owner, ownerIds.length);
    ownerIds.push(e.owner);
  }

  // The deepest claim on each point, who is making it, and the deepest claim by any
  // OTHER owner. Distance to a disc's rim, so negative is inside it, as everywhere else
  // in this file.
  const best = new Float64Array(count).fill(NO_RIVAL);
  const rival = new Float64Array(count).fill(NO_RIVAL);
  const owner = new Int32Array(count);

  for (const e of entities) {
    const oi = e.owner === null ? 0 : ownerIndex.get(e.owner)!;
    const reach = e.r * CLAIM_REACH;
    const col0 = Math.max(0, Math.floor((e.x - reach - minX) / cellW));
    const col1 = Math.min(cols, Math.ceil((e.x + reach - minX) / cellW));
    const row0 = Math.max(0, Math.floor((e.y - reach - minY) / cellH));
    const row1 = Math.min(rows, Math.ceil((e.y + reach - minY) / cellH));
    for (let row = row0; row <= row1; row++) {
      const dy = minY + row * cellH - e.y;
      for (let col = col0; col <= col1; col++) {
        const dx = minX + col * cellW - e.x;
        const d = Math.hypot(dx, dy) - e.r;
        const i = row * stride + col;
        if (d < best[i]) {
          // A closer disc belonging to somebody else pushes the incumbent down into the
          // rival slot; one of the owner's own discs only deepens its claim.
          if (oi !== owner[i]) rival[i] = best[i];
          best[i] = d;
          owner[i] = oi;
        } else if (oi !== owner[i] && d < rival[i]) {
          rival[i] = d;
        }
      }
    }
  }

  // The landmass, with enclosed water filled in. Flood the sea inward from the grid's
  // outer ring (outside every disc by construction); whatever it never reaches is a
  // lagoon, and becomes land at a depth of half a cell — as much as can be claimed for a
  // point whose nearest coast is a neighbouring sample.
  const land = new Float64Array(count);
  land.set(best);
  const halfCell = Math.min(cellW, cellH) * 0.5;
  const sea = new Uint8Array(count);
  const queue = new Int32Array(count);
  let head = 0, tail = 0;
  const flood = (i: number) => {
    if (sea[i] || land[i] < 0) return;
    sea[i] = 1;
    queue[tail++] = i;
  };
  for (let col = 0; col <= cols; col++) { flood(col); flood(rows * stride + col); }
  for (let row = 0; row <= rows; row++) { flood(row * stride); flood(row * stride + cols); }
  while (head < tail) {
    const i = queue[head++];
    const col = i % stride;
    const row = (i - col) / stride;
    if (col > 0) flood(i - 1);
    if (col < cols) flood(i + 1);
    if (row > 0) flood(i - stride);
    if (row < rows) flood(i + stride);
  }
  const filled = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    if (sea[i] || land[i] < 0) continue;
    land[i] = -halfCell;
    filled[i] = 1;
  }

  // A lagoon wider than a disc's reach has ground in the middle of it that no disc
  // argued over, and territory that nobody claims is a hole in the middle of a region.
  // Walk the claim outward through that ground a step at a time, so the far side of a
  // lagoon goes to whoever was nearest to it — including to nobody, where the ground it
  // is filling belongs to an ungrouped member.
  head = 0; tail = 0;
  const claimed = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    if (best[i] < NO_RIVAL) { claimed[i] = 1; queue[tail++] = i; }
  }
  const spread = (from: number, to: number) => {
    if (claimed[to] || !filled[to]) return;
    claimed[to] = 1;
    owner[to] = owner[from];
    queue[tail++] = to;
  };
  while (head < tail) {
    const i = queue[head++];
    const col = i % stride;
    const row = (i - col) / stride;
    if (col > 0) spread(i, i - 1);
    if (col < cols) spread(i, i + 1);
    if (row > 0) spread(i, i - stride);
    if (row < rows) spread(i, i + stride);
  }

  // How far a point sits from the border between its owner and the nearest rival:
  // half the gap between the two claims, zero exactly on the bisector between the two
  // discs — which is where an overlap gets halved. Filled ground has no claim depth to
  // compare, so it splits at the sample.
  const margin = new Float64Array(count);
  for (let i = 0; i < count; i++) margin[i] = filled[i] ? halfCell : (rival[i] - best[i]) / 2;

  const territoryField = new Float64Array(count);
  const regions = new Map<string, Outline>();
  for (let oi = 1; oi < ownerIds.length; oi++) {
    // The same number read from either side of a border — this owner's -m is its
    // neighbour's +m — which is what makes both trace the identical line rather than two
    // lines a hair apart. Past the coast it stops mattering who was nearest, and the
    // landmass takes over.
    let col0 = cols, row0 = rows, col1 = 0, row1 = 0;
    for (let i = 0; i < count; i++) {
      const v = Math.max(land[i], owner[i] === oi ? -margin[i] : margin[i]);
      territoryField[i] = v;
      if (v < 0) {
        const col = i % stride;
        const row = (i - col) / stride;
        if (col < col0) col0 = col;
        if (col > col1) col1 = col;
        if (row < row0) row0 = row;
        if (row > row1) row1 = row;
      }
    }
    if (col1 < col0 || row1 < row0) continue; // claimed nothing this grid can resolve
    const loops = marchLoops(territoryField, grid, {
      col0: col0 - 1, row0: row0 - 1, col1: col1 + 1, row1: row1 + 1,
    });
    const outline = outlineFrom(loops, resolutionRadius);
    if (outline) regions.set(ownerIds[oi]!, outline);
  }

  return { land: outlineFrom(marchLoops(land, grid), resolutionRadius) ?? EMPTY_OUTLINE, regions };
}

/** Decimated, smoothed and boxed — the last three steps every trace in this file ends
 *  with, once its loops are marched. */
function outlineFrom(loops: Pt[][], resolutionRadius: number): Outline | null {
  const kept = loops
    .map((loop) => decimateLoop(loop, resolutionRadius * SIMPLIFY_FACTOR))
    .filter((loop) => loop.length >= 3);
  if (kept.length === 0) return null;

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const loop of kept) {
    for (const p of loop) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
  }
  const path = kept.map((loop) => smoothClosedPath(loop)).filter((d) => d.length > 0).join(" ");
  if (!path) return null;
  return {
    path,
    bounds: { x0: minX, y0: minY, x1: maxX, y1: maxY },
    hasMultipleComponents: kept.length > 1,
  };
}

/**
 * Computes an entity's silhouette from its own isolated lattice layout. `graph` is
 * whatever set of nodes should be drawn as one shape — a group's direct members
 * (see buildGroupSubgraph) or a whole graph. `radiusOverrides` lets a caller give a
 * larger effective disc to a member that's itself a subgroup, so its own already-
 * computed size shows up as real estate in this shape (see computeAllGroupSilhouettes).
 */
export function computeSilhouette(graph: Graph, radiusOverrides?: ReadonlyMap<string, number>): Silhouette {
  const nodeIds = Object.keys(graph.nodes);
  if (nodeIds.length === 0) return EMPTY_SILHOUETTE;

  const layout = computeActiveLayout(graph);
  if (layout.layoutNodes.length === 0) return EMPTY_SILHOUETTE;

  const spacing = computeAdaptiveOpts(graph, latticeAlgorithm).spacing;
  const discRadius = Math.max(MIN_RADIUS, spacing * DISC_SCALE);

  const entities: Entity[] = layout.layoutNodes.map((n) => ({
    x: n.x,
    y: n.y,
    r: radiusOverrides?.get(n.id) ?? discRadius,
  }));

  const result = computeLoops(entities, discRadius);
  if (!result) return EMPTY_SILHOUETTE;

  const { x0, y0, x1, y1 } = result.bounds;
  const width = Math.max(1, x1 - x0);
  const height = Math.max(1, y1 - y0);
  const span = Math.max(width, height);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const scale = 1 / span;

  const path = result.loops
    .map((loop) => smoothClosedPath(loop.map((p) => ({ x: (p.x - cx) * scale, y: (p.y - cy) * scale }))))
    .filter((d) => d.length > 0)
    .join(" ");

  return {
    path,
    span,
    nodeCount: nodeIds.length,
    hasMultipleComponents: result.loops.length > 1,
  };
}

/**
 * How large a subgroup's disc should read inside its parent's layout, given how much
 * it transitively contains — deliberately NOT derived from the subgroup's own
 * Silhouette.span. That span lives in the subgroup's own isolated layout's units,
 * which come from computeAdaptiveOpts scaling to that subgraph's own shape; reusing it
 * as a radius in the parent's layout (a different graph, generally a different
 * adaptive spacing) conflates two unrelated unit systems — a small subgroup nested
 * under a tiny parent could compute a "radius" many times the parent's own spacing,
 * collapsing the parent's shape into just that one oversized child (verified: this is
 * exactly what an earlier version of this function did). Scaling off transitive
 * member count against the PARENT's own disc radius keeps both graphs' geometry in
 * the same units; sqrt gives sublinear growth (roughly area-proportional to content),
 * and the cap keeps a very large subgroup from blowing up the marching-squares grid
 * (a bigger bbox needs more cells to hold resolution — see MIN_CELLS_PER_DISC).
 */
function childDiscRadius(parentDiscRadius: number, transitiveCount: number): number {
  const multiplier = Math.min(3, 0.9 + 0.4 * Math.sqrt(Math.max(1, transitiveCount)));
  return parentDiscRadius * multiplier;
}

/**
 * Every group's silhouette, computed bottom-up and memoized by id: a parent group's
 * disc for a subgroup member is sized by how much that subgroup transitively contains
 * (see childDiscRadius), so nested groups show up as real estate in their parent's
 * shape instead of a single leaf-sized point. Cycle-safe defensively, though
 * computeMembership already guarantees the membership graph itself has none.
 */
export function computeAllGroupSilhouettes(graph: Graph): Map<string, Silhouette> {
  const memo = new Map<string, Silhouette>();

  function silhouetteFor(groupId: string, guard: Set<string>): Silhouette {
    const cached = memo.get(groupId);
    if (cached) return cached;
    if (guard.has(groupId)) return EMPTY_SILHOUETTE;
    guard.add(groupId);

    const sub = buildGroupSubgraph(graph, groupId);
    const parentSpacing = computeAdaptiveOpts(sub, latticeAlgorithm).spacing;
    const parentDiscRadius = Math.max(MIN_RADIUS, parentSpacing * DISC_SCALE);

    const radiusOverrides = new Map<string, number>();
    for (const id of Object.keys(sub.nodes)) {
      const orig = graph.nodes[id];
      if (orig?.isGroup && orig.members.length > 0) {
        silhouetteFor(id, guard); // ensures it's memoized; the radius itself comes from count, not span
        radiusOverrides.set(id, childDiscRadius(parentDiscRadius, transitiveMemberCount(graph, id)));
      }
    }
    const silhouette = computeSilhouette(sub, radiusOverrides);
    memo.set(groupId, silhouette);
    return silhouette;
  }

  for (const n of Object.values(graph.nodes)) {
    if (n.isGroup && n.members.length > 0) silhouetteFor(n.id, new Set());
  }
  return memo;
}
