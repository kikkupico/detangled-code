import type { Graph, GraphNode, GroupBox } from "./types";
import { computeDerived } from "./graphStructure";
import { applyGroupLayoutDepths } from "./algorithms/grouping";

export type { GroupBox };


export interface ViewModel {
  graph: Graph; // effective graph for layout/edgeRender
  pillCounts: Map<string, number>; // view node rendered as a pill -> absorbed content-node count
  boxes: GroupBox[]; // expanded non-empty groups, outermost first
  absorbedBy: Map<string, string>; // hidden original id -> the pill that absorbed it
}

const EMPTY_VIEW = (graph: Graph): ViewModel => ({
  graph,
  pillCounts: new Map(),
  boxes: [],
  absorbedBy: new Map(),
});

// Valid membership map: member id -> container group id (membership chains are acyclic).
export function buildMemberOf(graph: Graph): Map<string, string> {
  const memberOf = new Map<string, string>();
  for (const n of Object.values(graph.nodes)) {
    for (const m of n.members) memberOf.set(m, n.id);
  }
  return memberOf;
}

// Every node's chain of ancestor groups, outermost-first — the text view's breadcrumb.
// Built once for the whole graph rather than walked per node, since the reading column
// asks for all of them at once.
export function buildGroupPaths(graph: Graph): Map<string, string[]> {
  const memberOf = buildMemberOf(graph);
  const paths = new Map<string, string[]>();

  function pathFor(id: string, seen: Set<string>): string[] {
    const cached = paths.get(id);
    if (cached) return cached;
    const parent = memberOf.get(id);
    // Membership cycles are dropped by the parser, but a defensive guard keeps a bad
    // graph from hanging the reader rather than merely rendering oddly.
    if (parent === undefined || seen.has(parent)) return [];
    seen.add(parent);
    const path = [...pathFor(parent, seen), parent];
    paths.set(id, path);
    return path;
  }

  for (const id of Object.keys(graph.nodes)) pathFor(id, new Set([id]));
  return paths;
}

// --- Group tints ----------------------------------------------------------------------
// Each group gets a colour so adjacent/nested blobs are discernable; the canvas renders
// pastels by mixing the colour toward transparent/white, and the map draws a region as a
// wash of it. Assignment walks ALL groups in YAML document order (not just visible ones),
// so a group keeps its colour across collapse/expand and its pill matches its blob.

/** The colours a group can be given, all at a similar weight so no region shouts over its
 *  neighbours, and spread around the hue wheel because hue is the only thing that survives
 *  being drawn at 9% over the page. The first seven are the palette this had when the
 *  cycle was the whole algorithm; the rest fill its widest gaps — the biggest of which ran
 *  from amber all the way round to green with nothing in between.
 *
 *  Fourteen, not seven, because two regions only ever share a colour once there are more
 *  groups than this (see groupTints): the palette's size is the number of groups a graph
 *  can hold before any colour has to be used twice.
 *
 *  Several of these equal one of SOURCE_TINT's four hues exactly (this palette grew out of
 *  that one) — groupTints' `avoidHex` is what stops a group from landing on the same
 *  colour that already means "this whole graph" on the map. */
export const GROUP_TINTS = [
  "#4477dd", // blue
  "#22aa66", // green
  "#dd8822", // amber
  "#cc5588", // rose
  "#8855cc", // violet
  "#22aabb", // teal
  "#bb7744", // umber
  "#c84141", // red
  "#5c9f2d", // leaf
  "#5751cd", // indigo
  "#939d25", // gold
  "#23a997", // jade
  "#b851b8", // orchid
  "#2c9634", // forest
];

/** Where each tint sits on the hue wheel, so the assignment below can ask how far apart
 *  two of them read. Computed once from the hexes above rather than written beside them:
 *  a hand-kept number is a second place for a colour to be defined, and it would go stale
 *  the first time one is nudged. */
const TINT_HUES = GROUP_TINTS.map((hex) => {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const span = max - min;
  if (span === 0) return 0;
  const h = max === r ? (g - b) / span + (g < b ? 6 : 0) : max === g ? (b - r) / span + 2 : (r - g) / span + 4;
  return h * 60;
});

/** How far apart two hues read, in degrees — 180 is opposite, 0 is the same colour. */
function hueGap(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** The regions a node is drawn inside, outermost first, plus the node itself when the node
 *  IS a region. */
function enclosures(graph: Graph, id: string): string[] {
  const n = graph.nodes[id];
  if (!n) return [];
  const path = n.groupPath ?? [];
  return n.isGroup ? [...path, id] : path;
}

/**
 * Which groups end up drawn against which. Two regions that touch need different colours;
 * two at opposite ends of a graph can safely share one, and on a palette of any size
 * somebody has to.
 *
 * The rule is "every region that meets around a single node": for each node, the regions
 * holding it, its parents and its children all get linked to each other. One pass covers
 * every way a pair ends up side by side without needing a layout to see it —
 *
 *   - an edge between them, since a layout puts what is connected close together, and on
 *     the map their territories then share a border;
 *   - one nested inside the other, where the inner region is drawn ON its parent's wash
 *     and two near colours stack into one muddy tone;
 *   - and the case a plain edge walk misses, which is two regions with no edge between
 *     them at all that both hang off the same node. A layout has to put those siblings
 *     somewhere, and where it puts them is next to each other.
 */
function groupAdjacency(graph: Graph): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (a === b) return;
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b);
    adj.get(b)!.add(a);
  };

  for (const n of Object.values(graph.nodes)) {
    const around = new Set(enclosures(graph, n.id));
    for (const id of [...n.parents, ...n.children]) {
      for (const g of enclosures(graph, id)) around.add(g);
    }
    const ring = [...around];
    for (let i = 0; i < ring.length; i++) {
      for (let j = i + 1; j < ring.length; j++) link(ring[i], ring[j]);
    }
  }
  return adj;
}

/** Far enough apart to read as two colours. Past this the wheel keeps turning but the page
 *  stops noticing, so every candidate that clears it is treated as being as good as the
 *  rest — which leaves the choice among them to be made on something that matters instead
 *  of on degrees nobody can see. It is also the best three regions meeting at a point can
 *  do. */
const TINT_PLENTY = 120;
/** How much more a NEIGHBOUR's colour weighs than one used anywhere else on the page, in
 *  degrees of hue. Both count. Adjacency here is read off the graph's structure, and a
 *  layout can still fold two regions together that nothing said were related — so keeping
 *  the whole graph's colours spread out is the insurance for the pairs structure never
 *  predicted, and it is what stops two regions that merely happen to touch from landing on
 *  the two hues in this palette that sit closest together. Half a wheel of weight: enough
 *  that a neighbour always wins a straight fight, not so much that the rest of the page is
 *  ignored while it does. */
const NEIGHBOUR_WEIGHT = 90;

/**
 * A colour for every group, chosen so no two that are drawn against each other get the
 * same one — and, past that, so the whole graph's colours stay spread out.
 *
 * Greedy over document order, which is what keeps a group's colour stable: it depends on
 * the graph alone, so collapsing a group elsewhere can't repaint the map. Each group takes
 * the best colour still going, ranked by two things in order:
 *
 *   1. one no group has taken yet. This is what makes the palette's size a real
 *      guarantee — a graph with no more groups than GROUP_TINTS has gives every one of
 *      them its own colour, whatever the shape of the graph;
 *   2. then how far round the hue wheel it reads from the colours already on the page,
 *      counting its own neighbours' by NEIGHBOUR_WEIGHT more than the rest — which, with
 *      both readings past caring at TINT_PLENTY, means a distant region's colour only ever
 *      speaks up to veto a hue that would land right on top of it. Two regions
 *      sharing a border land on opposite sides of the wheel rather than on two
 *      neighbouring greens, and the colours left over still spread out instead of
 *      bunching up wherever the palette is densest.
 *
 * `avoidHex` takes one palette entry off the table entirely — used by the map, whose
 * landmass is already washed in this graph's own SOURCE_TINT, so a group must never
 * repeat the one colour that already means "this whole graph".
 */
export function groupTints(graph: Graph, avoidHex?: string): Map<string, string> {
  const ids = Object.values(graph.nodes).filter((n) => n.isGroup).map((n) => n.id);
  return pickTints(ids, groupAdjacency(graph), avoidHex);
}

/**
 * A colour per FAMILY: every top-level group picks one exactly as groupTints would, and
 * everything nested inside it — however deep — wears the same colour. The map uses this,
 * where a subgroup is told apart from its siblings by its hatching (groupHatchAngles)
 * rather than by a hue of its own, so the whole of a region reads as one colour from the
 * air.
 *
 * Adjacency is lifted to the families: two top-level groups are neighbours when anything
 * inside one is drawn against anything inside the other, since that is where their shared
 * colour meets.
 */
export function familyTints(graph: Graph, avoidHex?: string): Map<string, string> {
  const rootOf = (id: string) => graph.nodes[id]?.groupPath?.[0] ?? id;
  const adj = new Map<string, Set<string>>();
  for (const [a, others] of groupAdjacency(graph)) {
    const ra = rootOf(a);
    for (const b of others) {
      const rb = rootOf(b);
      if (ra === rb) continue;
      if (!adj.has(ra)) adj.set(ra, new Set());
      adj.get(ra)!.add(rb);
    }
  }
  const groups = Object.values(graph.nodes).filter((n) => n.isGroup);
  const roots = groups.filter((n) => !n.groupPath?.length).map((n) => n.id);
  const out = pickTints(roots, adj, avoidHex);
  for (const n of groups) {
    const tint = out.get(rootOf(n.id));
    if (tint && !out.has(n.id)) out.set(n.id, tint);
  }
  return out;
}

/** Hatch angles, in degrees of rotation from vertical, in the order siblings take them:
 *  the two diagonals first because they are the furthest apart from each other and from
 *  anything axis-aligned in the layout, then the two axes, then the four in between. */
export const HATCH_ANGLES = [45, 135, 0, 90, 22.5, 112.5, 67.5, 157.5];

/**
 * A line-hatching angle for every NESTED group (top-level groups are plain washes and get
 * none). A subgroup never takes its parent's angle — it is drawn over its parent's own
 * hatching, and two patterns at the same angle there read as one — and past that it takes
 * the angle least used, in order:
 *
 *   1. by its siblings, which a layout always puts side by side;
 *   2. anywhere else in its family. All of a family shares one colour, so two cousins
 *      the layout happens to put against each other are only told apart by angle, and
 *      structure can't predict which cousins those will be. Spreading angles across the
 *      whole family is the same insurance familyTints takes across the whole graph.
 *
 * Document order, like the tints, so a group's angle depends on the graph alone. A family
 * has to repeat an angle only past seven subgroups.
 */
export function groupHatchAngles(graph: Graph): Map<string, number> {
  const out = new Map<string, number>();
  const usedUnder = new Map<string, number[]>();
  const usedInFamily = new Map<string, number[]>();
  const count = (list: number[], a: number) => list.filter((u) => u === a).length;
  for (const n of Object.values(graph.nodes)) {
    if (!n.isGroup || !n.groupPath?.length) continue;
    const parent = n.groupPath[n.groupPath.length - 1];
    const root = n.groupPath[0];
    const parentAngle = out.get(parent);
    const siblings = usedUnder.get(parent) ?? [];
    const family = usedInFamily.get(root) ?? [];
    let pick = HATCH_ANGLES[0];
    let best: [number, number] = [Infinity, Infinity];
    for (const a of HATCH_ANGLES) {
      if (a === parentAngle) continue;
      const score: [number, number] = [count(siblings, a), count(family, a)];
      // Strictly better, so the earliest angle in the list wins a tie.
      if (score[0] < best[0] || (score[0] === best[0] && score[1] < best[1])) {
        best = score;
        pick = a;
      }
    }
    siblings.push(pick);
    family.push(pick);
    usedUnder.set(parent, siblings);
    usedInFamily.set(root, family);
    out.set(n.id, pick);
  }
  return out;
}

/** The greedy pick behind groupTints and familyTints: `ids` in order, each taking the best
 *  colour still going against its neighbours in `adj` — see groupTints for the ranking. */
function pickTints(ids: string[], adj: Map<string, Set<string>>, avoidHex?: string): Map<string, string> {
  const uses = new Array<number>(GROUP_TINTS.length).fill(0);
  const out = new Map<string, string>();
  const hueOf = new Map<string, number>();
  const spoken: number[] = [];

  /** How close `hue` comes to the nearest of `others`, past caring at TINT_PLENTY and
   *  wide open when there are none. */
  const nearest = (hue: number, others: number[]) => {
    let gap = TINT_PLENTY;
    for (const o of others) gap = Math.min(gap, hueGap(hue, o));
    return gap;
  };

  for (const id of ids) {
    const taken: number[] = [];
    for (const other of adj.get(id) ?? []) {
      const hue = hueOf.get(other);
      if (hue !== undefined) taken.push(hue);
    }

    let pick = 0;
    let bestFresh = -1;
    let bestGap = -1;
    for (let i = 0; i < GROUP_TINTS.length; i++) {
      if (avoidHex && GROUP_TINTS[i] === avoidHex) continue;
      const fresh = uses[i] === 0 ? 1 : 0;
      const gap = Math.min(
        nearest(TINT_HUES[i], taken),
        nearest(TINT_HUES[i], spoken) + NEIGHBOUR_WEIGHT,
      );
      // Strictly better, so the earliest colour in the palette wins a tie and the
      // assignment is the same every time it runs.
      if (fresh > bestFresh || (fresh === bestFresh && gap > bestGap)) {
        bestFresh = fresh;
        bestGap = gap;
        pick = i;
      }
    }

    uses[pick]++;
    spoken.push(TINT_HUES[pick]);
    out.set(id, GROUP_TINTS[pick]);
    hueOf.set(id, TINT_HUES[pick]);
  }
  return out;
}

export function deriveViewGraph(graph: Graph, collapsedGroupIds: ReadonlySet<string>): ViewModel {
  if (!Object.values(graph.nodes).some((n) => n.isGroup)) return EMPTY_VIEW(graph);

  // Valid membership only (parseGraph already filtered dangling/cyclic links into members).
  const memberOf = new Map<string, string>();
  for (const n of Object.values(graph.nodes)) {
    for (const m of n.members) memberOf.set(m, n.id);
  }
  // Stale ids (deleted/renamed groups, undo) are simply ignored.
  const collapsed = new Set([...collapsedGroupIds].filter((id) => graph.nodes[id]?.isGroup));

  // rep(id) = the OUTERMOST collapsed group on id's membership chain (including id itself),
  // else id. Outermost wins so collapsing an outer group absorbs everything inside it; inner
  // collapse flags stay in UI state and re-apply when the outer group expands.
  const repCache = new Map<string, string>();
  function rep(id: string): string {
    const hit = repCache.get(id);
    if (hit !== undefined) return hit;
    let result = id;
    let cur: string | undefined = id;
    while (cur !== undefined) {
      if (collapsed.has(cur)) result = cur;
      cur = memberOf.get(cur); // membership chains are acyclic by construction
    }
    repCache.set(id, result);
    return result;
  }

  const absorbedBy = new Map<string, string>();
  const boxGroupIds = new Set<string>();
  const visible = new Set<string>();
  for (const id of Object.keys(graph.nodes)) {
    const r = rep(id);
    if (r !== id) {
      absorbedBy.set(id, r);
    } else if (graph.nodes[id].isGroup && !collapsed.has(id) && graph.nodes[id].members.length > 0) {
      boxGroupIds.add(id); // expanded non-empty group: drawn as a box, not a node
    } else {
      visible.add(id);
    }
  }

  const mapParents = (parents: string[], self: string): string[] => {
    const out: string[] = [];
    for (const p of parents) {
      const r = rep(p);
      if (r !== self && visible.has(r) && !out.includes(r)) out.push(r);
    }
    return out;
  };

  const viewNodes: Record<string, GraphNode> = {};
  for (const id of visible) {
    const n = graph.nodes[id];
    let parents: string[];
    if (collapsed.has(id)) {
      // Pill: union of the group's own parents and every absorbed node's external parents.
      const raw = [...n.parents];
      for (const [aid, r] of absorbedBy) {
        if (r === id) raw.push(...graph.nodes[aid].parents);
      }
      parents = mapParents(raw, id);
    } else {
      parents = mapParents(n.parents, id);
    }
    // Layout clusters on groupPath: only ancestors actually drawn as boxes count in
    // this view (collapsed/absorbed groups are invisible to the layout).
    const boxPath = (n.groupPath ?? []).filter((gid) => boxGroupIds.has(gid));
    // Inherit order from ancestor group if not explicitly specified on the node itself.
    let order = n.order;
    if (order === undefined) {
      let cur = memberOf.get(id);
      while (cur !== undefined) {
        if (graph.nodes[cur]?.order !== undefined) {
          order = graph.nodes[cur].order;
          break;
        }
        cur = memberOf.get(cur);
      }
    }
    // parentRels survives via the spread; rerouted parents (group pills) won't match a
    // rel key and render as default edges — an aggregate edge has no single type.
    viewNodes[id] = {
      ...n,
      parents,
      children: [],
      members: [],
      depth: 0,
      height: 0,
      order,
      groupPath: boxPath.length > 0 ? boxPath : undefined,
    };
  }
  const { roots, leaves } = computeDerived(viewNodes);

  const pillCounts = new Map<string, number>();
  for (const id of visible) {
    const n = graph.nodes[id];
    if (!n.isGroup) continue;
    let count = 0;
    for (const [aid, r] of absorbedBy) {
      if (r === id && !graph.nodes[aid].isGroup) count++;
    }
    pillCounts.set(id, count); // collapsed groups and empty groups both render as pills
  }

  // Nesting = number of box ancestors above this box (chain is acyclic).
  const boxNesting = (id: string): number => {
    let n = 0;
    let cur = memberOf.get(id);
    while (cur !== undefined) {
      if (boxGroupIds.has(cur)) n++;
      cur = memberOf.get(cur);
    }
    return n;
  };

  // A visible view node belongs to every box its membership chain passes through, so an
  // outer box's bbox covers inner pills and inner boxes' members transitively.
  const boxMembers = new Map<string, string[]>();
  for (const id of boxGroupIds) boxMembers.set(id, []);
  for (const id of visible) {
    let cur = memberOf.get(id);
    while (cur !== undefined) {
      boxMembers.get(cur)?.push(id);
      cur = memberOf.get(cur);
    }
  }

  // True when `anc` is on `id`'s membership chain (strictly above it).
  const isMembershipAncestor = (anc: string, id: string): boolean => {
    let cur = memberOf.get(id);
    while (cur !== undefined) {
      if (cur === anc) return true;
      cur = memberOf.get(cur);
    }
    return false;
  };

  const boxes: GroupBox[] = [...boxGroupIds]
    .map((id) => {
      const g = graph.nodes[id];
      return {
        groupId: id,
        title: g.title,
        shortTitle: g.shortTitle,
        emoji: g.emoji,
        memberIds: boxMembers.get(id) ?? [],
        parents: mapParents(g.parents, id),
        children: mapParents(g.children, id),
        boxParents: g.parents.filter(
          (p) =>
            boxGroupIds.has(p) &&
            p !== id &&
            !isMembershipAncestor(p, id) &&
            !isMembershipAncestor(id, p),
        ),
        boxChildren: g.children.filter(
          (c) =>
            boxGroupIds.has(c) &&
            c !== id &&
            !isMembershipAncestor(c, id) &&
            !isMembershipAncestor(id, c),
        ),
        order: g.order,
        nesting: boxNesting(id),
      };
    })
    .sort((a, b) => a.nesting - b.nesting);

  applyGroupLayoutDepths(viewNodes, boxes);

  return {
    graph: { meta: graph.meta, nodes: viewNodes, roots, leaves, boxes },
    pillCounts,
    boxes,
    absorbedBy,
  };
}
