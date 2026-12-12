import type { GraphNode } from "./types";

// Structural derivation shared by parseGraph (authored YAML) and deriveViewGraph
// (collapse-rewritten view graphs): children lists, longest-path depth/height,
// order-group depth constraints, root/leaf sets. Mutates the node map in place.
export function computeDerived(nodes: Record<string, GraphNode>): { roots: string[]; leaves: string[] } {
  for (const node of Object.values(nodes)) {
    node.children = [];
  }
  for (const node of Object.values(nodes)) {
    for (const pid of node.parents) {
      if (nodes[pid]) {
        nodes[pid].children.push(node.id);
      }
    }
  }

  // Compute depth (longest path from any root)
  const depthCache = new Map<string, number>();
  function computeDepth(id: string, visited: Set<string>): number {
    if (depthCache.has(id)) return depthCache.get(id)!;
    if (visited.has(id)) return 0;
    visited.add(id);
    const node = nodes[id];
    if (node.parents.length === 0) {
      depthCache.set(id, 0);
      return 0;
    }
    const d =
      1 +
      Math.max(
        -1, // every parent dangling: a root in all but name
        ...node.parents
          .filter((p) => nodes[p])
          .map((p) => computeDepth(p, visited))
      );
    depthCache.set(id, d);
    return d;
  }

  // Compute height (longest path to any leaf)
  const heightCache = new Map<string, number>();
  function computeHeight(id: string, visited: Set<string>): number {
    if (heightCache.has(id)) return heightCache.get(id)!;
    if (visited.has(id)) return 0;
    visited.add(id);
    const node = nodes[id];
    if (node.children.length === 0) {
      heightCache.set(id, 0);
      return 0;
    }
    const h =
      1 +
      Math.max(
        ...node.children
          .filter((c) => nodes[c])
          .map((c) => computeHeight(c, visited))
      );
    heightCache.set(id, h);
    return h;
  }

  for (const id of Object.keys(nodes)) {
    nodes[id].depth = computeDepth(id, new Set());
    nodes[id].height = computeHeight(id, new Set());
  }

  // Apply order-based temporal constraints.
  // Nodes with the same `order` value are concurrent (same depth group).
  // Nodes in a higher-order group must appear below all nodes in the previous group.
  // We propagate any depth increase forward to the node's children.
  const orderGroups = new Map<number, string[]>();
  for (const node of Object.values(nodes)) {
    if (node.order !== undefined) {
      const group = orderGroups.get(node.order) ?? [];
      group.push(node.id);
      orderGroups.set(node.order, group);
    }
  }

  if (orderGroups.size > 1) {
    // Push a node to at least minDepth, then cascade to its children.
    function pushDepth(id: string, minDepth: number) {
      if (nodes[id].depth >= minDepth) return;
      nodes[id].depth = minDepth;
      for (const cid of nodes[id].children) {
        if (nodes[cid]) pushDepth(cid, minDepth + 1);
      }
    }

    const sortedOrders = [...orderGroups.keys()].sort((a, b) => a - b);
    for (let i = 0; i + 1 < sortedOrders.length; i++) {
      const groupA = orderGroups.get(sortedOrders[i])!;
      const groupB = orderGroups.get(sortedOrders[i + 1])!;
      const maxDepthA = Math.max(...groupA.map((id) => nodes[id].depth));
      for (const id of groupB) {
        pushDepth(id, maxDepthA + 1);
      }
    }
  }

  const roots = Object.keys(nodes).filter((id) => nodes[id].parents.length === 0);
  const leaves = Object.keys(nodes).filter((id) => nodes[id].children.length === 0);

  return { roots, leaves };
}

// Membership is a functional graph (each node points at ≤1 group via `group:`). A link
// survives iff the target exists, is a group, isn't the node itself, and following
// surviving links never returns to the start — nodes ON a membership cycle lose their
// own link, but members hanging off the cycle keep theirs (lint names only the cycle's
// nodes). Populates `members` on every node; invalid `group:` values stay on the node
// raw so lint can report them.
export function computeMembership(nodes: Record<string, GraphNode>): void {
  const link = new Map<string, string>();
  for (const node of Object.values(nodes)) {
    const gid = node.group;
    if (gid !== undefined && gid !== node.id && nodes[gid]?.isGroup) {
      link.set(node.id, gid);
    }
  }

  const resolved = new Set<string>();
  for (const start of [...link.keys()]) {
    if (resolved.has(start)) continue;
    const path: string[] = [];
    const onPath = new Set<string>();
    let cur: string | undefined = start;
    while (cur !== undefined && link.has(cur) && !resolved.has(cur)) {
      if (onPath.has(cur)) {
        for (let i = path.indexOf(cur); i < path.length; i++) {
          link.delete(path[i]);
        }
        break;
      }
      onPath.add(cur);
      path.push(cur);
      cur = link.get(cur);
    }
    for (const id of path) resolved.add(id);
  }

  for (const node of Object.values(nodes)) {
    node.members = [];
  }
  for (const [id, gid] of link) {
    nodes[gid].members.push(id);
  }

  for (const node of Object.values(nodes)) {
    const path: string[] = [];
    let cur = link.get(node.id);
    while (cur !== undefined) {
      path.unshift(cur);
      cur = link.get(cur);
    }
    node.groupPath = path.length > 0 ? path : undefined;
  }
}
