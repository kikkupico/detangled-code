import type { Graph, GraphNode, GroupBox } from "../types";
import type { Ordering, DummyChain } from "./layered";


// Group-cluster support for the layered algorithms. Expanded groups reach the layout as
// a `groupPath` on each member node (ancestor blob chain, outermost-first — stamped by
// deriveViewGraph). Groups render as per-row hugging blobs, so the layout only needs
// gentle guarantees — node placement stays the priority:
//   1. members of a cluster stay CONTIGUOUS within every row (so a blob never swallows
//      a foreign node on a shared row), with ONE global left-right order for sibling
//      clusters (so two blobs can't interleave across rows), and
//   2. row-neighbors separated by blob borders get extra horizontal breathing room.

export type ClusterPaths = Map<string, readonly string[]>;

// The renderer draws a blob hugging each row's member run at member extremes
// ± (NODE_RADIUS + 26 + 18·(maxNesting − nesting)) (GraphView.tsx boxBlobs). Spacing
// must clear those walls, so mirror the formula plus the neighbor's radius + air.
export function makeWallOf(paths: ClusterPaths): (nesting: number) => number {
  let maxLen = 0;
  for (const p of paths.values()) maxLen = Math.max(maxLen, p.length);
  const maxNesting = Math.max(0, maxLen - 1);
  return (nesting) => 26 + 18 * (maxNesting - nesting) + 20 + 4;
}

// An ungrouped row-neighbor still needs its own radius + air beyond the wall.
const OUTSIDE_NODE_CLEARANCE = 24;

// Collapsed groups render as label-wide text, not circles — spacing must reserve that
// width or adjacent labels overlap. Mirrors GraphView's groupLabel/groupLabelWidth maths.
export function makeHalfWidth(graph: Graph): (id: string) => number {
  const half = new Map<string, number>();
  for (const n of Object.values(graph.nodes)) {
    if (!n.isGroup) continue;
    const label = `${n.emoji ? n.emoji + " " : ""}${n.shortTitle}`;
    half.set(n.id, (label.length * 7 + 10) / 2);
  }
  return (id) => half.get(id) ?? 20;
}

export function buildClusterPaths(graph: Graph, dummyChains: DummyChain[] = []): ClusterPaths {
  const paths: ClusterPaths = new Map();
  for (const n of Object.values(graph.nodes)) {
    if (n.groupPath && n.groupPath.length > 0) paths.set(n.id, n.groupPath);
  }
  if (paths.size === 0) return paths;
  // A long edge's dummies inherit the endpoints' common cluster prefix, so an
  // intra-group edge keeps its waypoints inside the box.
  for (const c of dummyChains) {
    const a = graph.nodes[c.from]?.groupPath ?? [];
    const b = graph.nodes[c.to]?.groupPath ?? [];
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    if (i > 0) {
      const prefix = a.slice(0, i);
      for (const d of c.chain) paths.set(d, prefix);
    }
  }
  return paths;
}

// Minimum center-to-center x-distance between two row-neighbors: the base gap, or the
// sum of every blob wall the pair straddles.
export function clusterGap(
  paths: ClusterPaths,
  wallOf: (nesting: number) => number,
  a: string,
  b: string,
  base: number,
  halfWidthOf?: (id: string) => number,
): number {
  // Wide items (collapsed-group pills) need their rendered halves cleared even when no
  // cluster border sits between them.
  const pairBase = halfWidthOf ? Math.max(base, halfWidthOf(a) + halfWidthOf(b) + 20) : base;
  const pa = paths.get(a) ?? [];
  const pb = paths.get(b) ?? [];
  let i = 0;
  while (i < pa.length && i < pb.length && pa[i] === pb[i]) i++;
  if (pa.length === i && pb.length === i) return pairBase;
  let walls = 0;
  for (let k = i; k < pa.length; k++) walls += wallOf(k);
  for (let k = i; k < pb.length; k++) walls += wallOf(k);
  if (pa.length === i || pb.length === i) walls += OUTSIDE_NODE_CLEARANCE;
  return Math.max(pairBase, walls);
}

// Reorder one row so nodes sharing a cluster are contiguous, recursively for nested
// clusters. A cluster block sorts by its global `rank` when given (see below) so sibling
// clusters keep ONE left-right order on every row — without that, two boxes can
// interleave across rows and no amount of spacing can make their rectangles disjoint.
// Blocks without a rank (and plain nodes) sort by the mean of their current indices,
// preserving the crossing-reduction's intent as far as the constraint allows.
export function projectClusterRow(
  row: string[],
  paths: ClusterPaths,
  level = 0,
  rank?: Map<string, number>,
): string[] {
  interface Bucket {
    key: string | null;
    ids: string[];
    sum: number;
  }
  const buckets: Bucket[] = [];
  const byKey = new Map<string, Bucket>();
  row.forEach((id, idx) => {
    const key = paths.get(id)?.[level] ?? null;
    if (key === null) {
      buckets.push({ key, ids: [id], sum: idx });
      return;
    }
    let b = byKey.get(key);
    if (!b) {
      b = { key, ids: [], sum: 0 };
      byKey.set(key, b);
      buckets.push(b);
    }
    b.ids.push(id);
    b.sum += idx;
  });
  const span = Math.max(row.length - 1, 1);
  const keyOf = (b: Bucket): number => {
    const r = b.key !== null ? rank?.get(b.key) : undefined;
    return r !== undefined ? r * span : b.sum / b.ids.length;
  };
  buckets.sort((a, b) => keyOf(a) - keyOf(b));
  const out: string[] = [];
  for (const b of buckets) {
    if (b.key === null || b.ids.length === 1) out.push(...b.ids);
    else out.push(...projectClusterRow(b.ids, paths, level + 1, rank));
  }
  return out;
}

// Two passes: first make members contiguous per row, then derive each cluster's global
// rank (mean normalized position of its items across all rows) and re-project every row
// with that shared rank so sibling boxes never swap sides between rows.
export function enforceClusterContiguity(order: Ordering, maxDepth: number, paths: ClusterPaths): void {
  if (paths.size === 0) return;
  for (let d = 0; d <= maxDepth; d++) {
    const layer = order[d];
    if (layer && layer.length > 1) order[d] = projectClusterRow(layer, paths);
  }

  const acc = new Map<string, { sum: number; n: number }>();
  for (let d = 0; d <= maxDepth; d++) {
    const layer = order[d];
    if (!layer) continue;
    const span = Math.max(layer.length - 1, 1);
    layer.forEach((id, i) => {
      for (const gid of paths.get(id) ?? []) {
        const a = acc.get(gid) ?? { sum: 0, n: 0 };
        a.sum += i / span;
        a.n++;
        acc.set(gid, a);
      }
    });
  }
  const rank = new Map<string, number>();
  for (const [gid, a] of acc) rank.set(gid, a.sum / a.n);

  for (let d = 0; d <= maxDepth; d++) {
    const layer = order[d];
    if (layer && layer.length > 1) order[d] = projectClusterRow(layer, paths, 0, rank);
  }
}

// A cluster's box spans every row between its topmost and bottommost member — including
// rows where it has no member at all. Ghost items (edge-less, carrying the cluster path)
// on each such row give ordering contiguity and the box-repair pass an anchor to reserve
// space around. Ghosts are layout scaffolding only — never rendered, never in edges.
// Mutates `paths` (registers each ghost's path) and returns the ghost ids per depth.
export function computeClusterGhosts(
  paths: ClusterPaths,
  depthOf: (id: string) => number | undefined,
): Map<number, string[]> {
  const ghostsByDepth = new Map<number, string[]>();
  if (paths.size === 0) return ghostsByDepth;
  const depthsOf = new Map<string, Set<number>>();
  for (const [id, path] of paths) {
    const d = depthOf(id);
    if (d === undefined) continue;
    for (const gid of path) {
      let ds = depthsOf.get(gid);
      if (!ds) {
        ds = new Set();
        depthsOf.set(gid, ds);
      }
      ds.add(d);
    }
  }
  // Ghost path = the cluster chain up to and including the group itself, taken from any
  // member's path.
  const pathTo = new Map<string, readonly string[]>();
  for (const path of paths.values()) {
    for (let i = 0; i < path.length; i++) {
      if (!pathTo.has(path[i])) pathTo.set(path[i], path.slice(0, i + 1));
    }
  }
  let counter = 0;
  for (const [gid, ds] of depthsOf) {
    const min = Math.min(...ds);
    const max = Math.max(...ds);
    for (let d = min + 1; d < max; d++) {
      if (ds.has(d)) continue;
      const ghostId = `__ghost_${counter++}`;
      const list = ghostsByDepth.get(d) ?? [];
      list.push(ghostId);
      ghostsByDepth.set(d, list);
      paths.set(ghostId, pathTo.get(gid)!);
    }
  }
  return ghostsByDepth;
}

/**
 * Ensures linked groups and their member nodes obey DAG depth flow:
 * child groups sit below parent groups with a gap (default 2 lanes if no direct
 * member edges exist, or 1 lane if direct member edges connect them).
 */
export function applyGroupLayoutDepths(
  nodes: Record<string, GraphNode>,
  boxes?: GroupBox[],
  defaultGap = 2,
): void {
  if (!boxes || boxes.length === 0) return;

  const boxMembersMap = new Map<string, string[]>();
  for (const b of boxes) {
    boxMembersMap.set(b.groupId, b.memberIds.filter((id) => nodes[id] !== undefined));
  }

  function pushNodeDepth(id: string, minDepth: number) {
    if (nodes[id].depth >= minDepth) return;
    const diff = minDepth - nodes[id].depth;
    nodes[id].depth = minDepth;
    for (const cid of nodes[id].children) {
      if (nodes[cid]) pushNodeDepth(cid, nodes[cid].depth + diff);
    }
  }

  function shiftGroup(groupId: string, shift: number) {
    const members = boxMembersMap.get(groupId) ?? [];
    for (const m of members) {
      nodes[m].depth += shift;
    }
    for (const m of members) {
      for (const cid of nodes[m].children) {
        if (nodes[cid] && !members.includes(cid)) {
          pushNodeDepth(cid, nodes[m].depth + 1);
        }
      }
    }
  }

  let changed = true;
  let iterations = 0;
  const maxIterations = boxes.length * 2 + 10;

  while (changed && iterations++ < maxIterations) {
    changed = false;
    for (const box of boxes) {
      const members = boxMembersMap.get(box.groupId) ?? [];
      if (members.length === 0) continue;

      const hasExternalMemberParent = members.some((m) =>
        nodes[m].parents.some((p) => !members.includes(p)),
      );

      if (!hasExternalMemberParent) {
        for (const pId of box.boxParents) {
          const pMembers = boxMembersMap.get(pId) ?? [];
          if (pMembers.length === 0) continue;
          const maxParentDepth = Math.max(...pMembers.map((m) => nodes[m].depth));
          const currentMinDepth = Math.min(...members.map((m) => nodes[m].depth));
          const targetMinDepth = maxParentDepth + defaultGap;

          if (currentMinDepth < targetMinDepth) {
            const shift = targetMinDepth - currentMinDepth;
            shiftGroup(box.groupId, shift);
            changed = true;
          }
        }

        for (const pId of box.parents) {
          if (!nodes[pId]) continue;
          const parentDepth = nodes[pId].depth;
          const currentMinDepth = Math.min(...members.map((m) => nodes[m].depth));
          const targetMinDepth = parentDepth + defaultGap;

          if (currentMinDepth < targetMinDepth) {
            const shift = targetMinDepth - currentMinDepth;
            shiftGroup(box.groupId, shift);
            changed = true;
          }
        }
      }

      for (const cId of box.children) {
        if (!nodes[cId]) continue;
        const hasParentInBox = nodes[cId].parents.some((p) => members.includes(p));
        if (hasParentInBox) continue;
        const maxBoxDepth = Math.max(...members.map((m) => nodes[m].depth));
        const targetChildDepth = maxBoxDepth + defaultGap;

        if (nodes[cId].depth < targetChildDepth) {
          pushNodeDepth(cId, targetChildDepth);
          changed = true;
        }
      }
    }
  }
}


