// Widgets: self-contained HTML/SVG snippets authored as ```widget fenced code
// blocks inside a node's markdown content. This module holds the pure
// classification logic shared by the renderer (WidgetBlock) and the editor lint
// (GraphEditor.analyze) so both agree on what counts as a renderable widget.

export type WidgetMode = "empty" | "oversize" | "iframe" | "inline";
export const MAX_WIDGET_BYTES = 50_000;

// A widget with a <script> needs the sandboxed iframe path; anything else is
// sanitized inline. Misclassification only affects fidelity, never safety —
// both render paths are safe on their own.
export function classifyWidget(source: string): WidgetMode {
  const s = source.trim();
  if (!s) return "empty";
  if (s.length > MAX_WIDGET_BYTES) return "oversize";
  return /<script\b/i.test(s) ? "iframe" : "inline";
}
