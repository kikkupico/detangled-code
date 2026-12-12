// What the map's search shows of a node's prose. The matching itself is in MapView.

const SNIPPET_RADIUS = 46;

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
