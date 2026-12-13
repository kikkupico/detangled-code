// The changes of a graph made from a diff, as the change summary lists them: each one
// what heads its section in the column below.
import type { Graph } from "./types";

/** One change, as the summary lists it: what its section below is headed with. */
export interface ChangeRow {
  id: string;
  emoji: string;
  title: string;
  /** `file:lines`, as the content gives it. */
  where: string;
  added: number;
  removed: number;
}

// A change's content opens with where it is and its size: "`path:lines` · +N −M".
const WHERE = /^`([^`]+)` · \+(\d+) −(\d+)(?:\n+|$)/;

/** A change's opening line, read, and the content after it. Null for content that doesn't
 *  open with one (a group, or a graph not made from a change). */
export function splitWhere(content: string): { where: string; added: number; removed: number; rest: string } | null {
  const m = WHERE.exec(content);
  return m && { where: m[1], added: Number(m[2]), removed: Number(m[3]), rest: content.slice(m[0].length) };
}

/** The changes of a graph, in the order its column reads them. Each row is what heads its
 *  section: a change without that line (a graph not made from a change) is left out. */
export function changeRows(graph: Graph, order: string[]): ChangeRow[] {
  const out: ChangeRow[] = [];
  for (const id of order) {
    const n = graph.nodes[id];
    const w = n && !n.isGroup ? splitWhere(n.content) : null;
    if (!n || !w) continue;
    out.push({ id, emoji: n.emoji, title: n.title, where: w.where, added: w.added, removed: w.removed });
  }
  return out;
}
