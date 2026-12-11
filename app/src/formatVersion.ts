// Versioning for the Detangled YAML format.
//
// The format has quietly grown several generations — a flat top-level node map, then
// meta+nodes with a single `tour`, then `tours`, groups, typed edges, and now edge notes and
// quiz blocks. Nothing in a document said which generation it belonged to, so nothing could
// tell an old graph from a new one that simply doesn't use the newer features.
//
//   version 1 — everything written before the format was versioned. Includes the legacy flat
//               node map and the `tour`/`tourTitle` shape; both still parse, and always will.
//   version 2 — the current format: `meta` + `nodes`, `meta.version: 2`, `meta.tours`,
//               annotated typed edges ({ id, rel, note }), groups, widget and quiz blocks.
//
// Two rules keep this from becoming a maintenance burden:
//   1. The parser NEVER refuses an older document. A version is a label, not a gate — a v1
//      graph shared in 2025 must still open in 2035.
//   2. An absent version is inferred, never assumed current, so graphs written before this
//      field existed can still be told apart.

/** The version a document is treated as when it doesn't declare one. */
export const LEGACY_VERSION = 1;

/** A declared `meta.version`, if it's a sane positive integer. */
export function declaredVersion(raw: unknown): number | null {
  if (!raw || typeof raw !== "object") return null;
  const meta = (raw as Record<string, unknown>).meta;
  if (!meta || typeof meta !== "object") return null;
  const v = (meta as Record<string, unknown>).version;
  if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
  // Written as a string ("2") by a model that quoted it — accept rather than lose the
  // declaration over a quoting habit.
  if (typeof v === "string" && /^\d+$/.test(v.trim())) {
    const n = parseInt(v.trim(), 10);
    if (n > 0) return n;
  }
  return null;
}
