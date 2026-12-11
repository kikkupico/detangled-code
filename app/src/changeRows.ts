// The changes of a graph made from a diff, as the change summary lists them: each one
// what heads its section in the column below.
import type { Graph } from "./types";

/** One change, as the summary lists it: what its section below is headed with. */
export interface ChangeRow {
  id: string;
  emoji: string;
  title: string;
  /** `file:lines`, as the section gives it. */
  where: string;
  added: number;
  removed: number;
}

// A change's section opens with where it is and its size: "`path:lines` · +N −M".
const WHERE = /^`([^`]+)` · \+(\d+) −(\d+)$/m;

/** The changes of a graph, in the order its column reads them. Each row is what heads its
 *  section: a change without that line (a graph not made from a change) is left out. */
export function changeRows(graph: Graph, order: string[]): ChangeRow[] {
  const out: ChangeRow[] = [];
  for (const id of order) {
    const n = graph.nodes[id];
    const m = n && !n.isGroup ? WHERE.exec(n.content) : null;
    if (!n || !m) continue;
    out.push({ id, emoji: n.emoji, title: n.title, where: m[1], added: Number(m[2]), removed: Number(m[3]) });
  }
  return out;
}
