// Links a change has only because it names a class. The analysis links it to every changed
// member of that class, which the reading order needs; a reader sees one use of one class,
// in the column (NodePane) and on the map (detailLayout) alike.
import type { Graph, GraphNode } from "./types";

/** The members of one class a change is linked to only because it names the class. */
export interface ClassUse {
  name: string;
  /** The class's own change, when it has one. */
  cls?: GraphNode;
  members: GraphNode[];
}

/** A row's links, with those that come from naming a class gathered into one entry where
 *  the first of them stood. Even a single member: a link to it would say the change uses
 *  that member, and it doesn't name it. */
export function gatherClasses(nodes: GraphNode[], self: GraphNode): (GraphNode | ClassUse)[] {
  const fileOf = (n: GraphNode) => n.group ?? "";
  const uses = new Map<string, ClassUse>();
  for (const n of nodes) {
    const name = self.parentVia?.[n.id];
    if (!name) continue;
    const key = `${fileOf(n)}#${name}`;
    const use = uses.get(key) ?? { name, members: [] };
    use.members.push(n);
    uses.set(key, use);
  }
  const placed = new Set<ClassUse>();
  for (const n of nodes) {
    const use = self.parentVia?.[n.id] ? undefined : uses.get(`${fileOf(n)}#${n.shortTitle}`);
    if (use) use.cls = n;
  }
  return nodes.flatMap<GraphNode | ClassUse>((n) => {
    const via = self.parentVia?.[n.id];
    const use = uses.get(`${fileOf(n)}#${via ?? n.shortTitle}`);
    if (!use || (!via && use.cls !== n)) return [n];
    if (placed.has(use)) return [];
    placed.add(use);
    return [use];
  });
}

/** The parents of `child` whose line the map leaves out at rest: all but one per class it
 *  names. The one kept goes to the class's own change, or without one to its first member. */
export function foldedParents(graph: Graph, child: GraphNode): Set<string> {
  const folded = new Set<string>();
  if (!child.parentVia) return folded;
  const parents = child.parents.map((p) => graph.nodes[p]).filter(Boolean);
  for (const entry of gatherClasses(parents, child)) {
    if ("id" in entry) continue;
    for (const m of entry.cls ? entry.members : entry.members.slice(1)) folded.add(m.id);
  }
  return folded;
}
