import type { Graph, GraphNode } from "./types";

// Jump-to-node ranking. Deliberately blunt and explicable: what you typed at the START of a
// title beats the same string in the middle of one, and any title match beats a body match.
// Body hits carry a snippet so a result nobody can place by title still makes sense.

const MAX_RESULTS = 12;
const SNIPPET_RADIUS = 46;

export interface Hit {
  node: GraphNode;
  score: number;
  snippet?: string;
}

/** Markdown noise (fences, emphasis, links, images) would dominate short snippets.
 *  Exported because the map's search index (graphDetail.ts) stores its node prose in
 *  exactly this form — one stripping rule for full-text search, wherever it runs. */
export function plainish(content: string): string {
  return content
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** A window of `text` around the match at `at`, elided at both ends. Exported for the
 *  same reason as plainish: the map's search draws the same kind of row. */
export function snippetAround(text: string, at: number, len: number): string {
  const start = Math.max(0, at - SNIPPET_RADIUS);
  const end = Math.min(text.length, at + len + SNIPPET_RADIUS);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

export function searchNodes(graph: Graph, query: string): Hit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: Hit[] = [];
  for (const node of Object.values(graph.nodes)) {
    const title = node.title.toLowerCase();
    const short = node.shortTitle.toLowerCase();
    let score = 0;
    if (title.startsWith(q) || short.startsWith(q)) score = 100;
    else if (title.includes(q) || short.includes(q)) score = 70;

    if (score > 0) {
      hits.push({ node, score });
      continue;
    }
    const body = plainish(node.content);
    const at = body.toLowerCase().indexOf(q);
    if (at >= 0) hits.push({ node, score: 30, snippet: snippetAround(body, at, q.length) });
  }
  // Shorter titles first within a score band: an exact-ish match on a two-word node is
  // almost always what someone typing three letters meant.
  hits.sort((a, b) => b.score - a.score || a.node.title.length - b.node.title.length);
  return hits.slice(0, MAX_RESULTS);
}

