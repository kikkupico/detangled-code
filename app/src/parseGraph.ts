import yaml from "js-yaml";
import type { Outside, Reach, ReachPlace, OutsideUse, Graph, GraphNode, GraphMeta, CustomTour, GraphLink, EdgeRel, ChangeInfo, ChangeFile } from "./types";
import { EDGE_RELS } from "./types";
import { computeDerived, computeMembership } from "./graphStructure";
import { declaredVersion, LEGACY_VERSION } from "./formatVersion";

// Graph links can come from untrusted (shared) YAML, so they're rendered as
// real anchors. Only allow http(s) and root-relative URLs; drop everything
// else (javascript:, data:, etc.) to avoid stored-XSS via a malicious link.
function sanitizeLinkUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const url = raw.trim();
  if (!url) return null;
  if (url.startsWith("/")) return url; // root-relative (e.g. /map?share=<id>#<key>)
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return url;
  } catch {
    /* not an absolute URL */
  }
  return null;
}

// A parents entry is either a plain id (a plain link) or `{ id, rel, note }` for a typed
// edge, where `rel` is one kind or a list of them. Unknown kinds are dropped at parse time
// (lenient), and the rest sorted strongest first. `via` is the class the code names, when the
// parent is one of its members and is linked only through it.
type RawParent = string | { id?: unknown; rel?: unknown; note?: unknown; via?: unknown };

// Notes are rendered as plain text beside the relationship, never as markdown or HTML, so
// the only sanitizing needed is length: a runaway note would overflow the edge chip and the
// link rows. The generation rules ask for ~12 words; this is the hard backstop.
const MAX_NOTE_CHARS = 120;

interface RawNode {
  title?: string;
  short_title?: string;
  emoji?: string;
  content?: string;
  parents?: RawParent[];
  order?: number;
  kind?: string;
  group?: string;
  outside?: unknown;
  outside_uses?: unknown;
}

const SORTS = ["use", "type", "test"] as const;

/** How many rings the map draws. */
const MAX_RINGS = 3;

function parseReach(raw: unknown, nodes: Record<string, GraphNode>): Reach | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const places = new Map<string, ReachPlace>();
  for (const entry of Array.isArray(r.places) ? r.places as unknown[] : []) {
    if (!entry || typeof entry !== "object") continue;
    const p = entry as Record<string, unknown>;
    if (typeof p.id !== "string" || !p.id || places.has(p.id) || typeof p.path !== "string" || !p.path) continue;
    const ring = count(p.ring);
    if (ring < 1 || ring > MAX_RINGS) continue;
    // Each ring hangs off the one before it, so a place that hangs off nothing is dropped.
    const uses = (Array.isArray(p.uses) ? p.uses as unknown[] : [])
      .filter((u): u is string => typeof u === "string" && (ring === 1 ? Object.hasOwn(nodes, u) : places.get(u)?.ring === ring - 1));
    if (!uses.length) continue;
    places.set(p.id, {
      id: p.id, ring, path: p.path, line: count(p.line),
      within: typeof p.in === "string" ? p.in : undefined,
      code: typeof p.code === "string" ? p.code : "",
      uses,
    });
  }
  // Fewer than are listed can't be right, and would draw more than a whole ring.
  const files = count(r.files);
  const listed = new Set([...places.values()].map((p) => p.path)).size;
  return places.size ? { places: [...places.values()], ...(files >= listed && { files }), capped: r.capped === true } : undefined;
}

function parseOutside(raw: RawNode | undefined): Outside | undefined {
  if (!raw?.outside || typeof raw.outside !== "object") return undefined;
  const o = raw.outside as Record<string, unknown>;
  const uses: OutsideUse[] = [];
  for (const entry of Array.isArray(raw.outside_uses) ? raw.outside_uses as unknown[] : []) {
    if (!entry || typeof entry !== "object") continue;
    const u = entry as Record<string, unknown>;
    const as = SORTS.find((s) => s === u.as);
    if (!as || typeof u.path !== "string" || !u.path) continue;
    uses.push({
      as,
      rel: EDGE_RELS.find((r) => r === u.rel),
      path: u.path,
      line: count(u.line),
      within: typeof u.in === "string" ? u.in : undefined,
      code: typeof u.code === "string" ? u.code : "",
    });
  }
  // Never fewer than are listed.
  const of = (as: OutsideUse["as"]) => Math.max(count(o[as]), uses.filter((u) => u.as === as).length);
  return { counts: { use: of("use"), type: of("type"), test: of("test") }, uses, deleted: o.deleted === true, capped: o.capped === true };
}

function parseParents(raw: RawParent[] | undefined): {
  parents: string[];
  parentRels?: Record<string, EdgeRel[]>;
  parentNotes?: Record<string, string>;
  parentVia?: Record<string, string>;
} {
  const parents: string[] = [];
  let parentRels: Record<string, EdgeRel[]> | undefined;
  let parentNotes: Record<string, string> | undefined;
  let parentVia: Record<string, string> | undefined;
  for (const entry of raw ?? []) {
    if (typeof entry === "string") {
      parents.push(entry);
    } else if (entry && typeof entry === "object" && typeof entry.id === "string") {
      parents.push(entry.id);
      if (typeof entry.via === "string" && entry.via) (parentVia ??= {})[entry.id] = entry.via;
      const kinds = (Array.isArray(entry.rel) ? entry.rel : [entry.rel])
        .filter((k): k is EdgeRel => EDGE_RELS.includes(k as EdgeRel))
        .sort((a, b) => EDGE_RELS.indexOf(a) - EDGE_RELS.indexOf(b));
      if (kinds.length) {
        (parentRels ??= {})[entry.id] = [...new Set(kinds)];
        // A note without a rel annotates nothing, so it's dropped with the unknown rel.
        if (typeof entry.note === "string" && entry.note.trim()) {
          (parentNotes ??= {})[entry.id] = entry.note.trim().slice(0, MAX_NOTE_CHARS);
        }
      }
    }
  }
  return { parents, parentRels, parentNotes, parentVia };
}

interface RawMeta {
  version?: unknown;
  title?: string;
  description?: string;
  start?: string[] | string;
  tour?: string[];
  tourTitle?: string;
  tours?: Array<{ title?: string; nodes?: string[] }>;
  links?: Array<{ label?: string; title?: string; url?: string }>;
  layout?: string;
  change?: unknown;
}

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA_RE = /^[0-9a-f]{7,64}$/;
const STATUSES = new Set(["added", "deleted", "modified", "renamed"]);
const ROLES = new Set(["source", "test", "types", "other"]);
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** meta.change, checked field by field: anything malformed is dropped rather than shown.
 *  The pull request's URL is rebuilt from its repo and number, never taken as written. */
function parseChange(raw: unknown): ChangeInfo | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const c = raw as Record<string, unknown>;
  if (typeof c.base !== "string" || !Array.isArray(c.files)) return undefined;
  const files: ChangeFile[] = [];
  for (const f of c.files as unknown[]) {
    if (!f || typeof f !== "object") continue;
    const r = f as Record<string, unknown>;
    if (typeof r.path !== "string" || !r.path) continue;
    files.push({
      path: r.path,
      status: STATUSES.has(r.status as string) ? (r.status as ChangeFile["status"]) : "modified",
      added: count(r.added),
      removed: count(r.removed),
      decls: count(r.decls),
      role: ROLES.has(r.role as string) ? (r.role as ChangeFile["role"]) : "other",
      binary: r.binary === true,
      node: typeof r.node === "string" ? r.node : undefined,
    });
  }
  const repo = typeof c.repo === "string" && REPO_RE.test(c.repo) ? c.repo : null;
  const number = typeof c.number === "number" && Number.isInteger(c.number) && c.number > 0 ? c.number : null;
  return {
    label: typeof c.label === "string" ? c.label : "",
    base: c.base,
    head: typeof c.head === "string" ? c.head : undefined,
    pr: repo && number ? { repo, number, url: `https://github.com/${repo}/pull/${number}` } : undefined,
    dependencies: typeof c.dependencies === "number" ? count(c.dependencies) : undefined,
    files,
  };
}

export const isSha = (s: string | undefined): s is string => !!s && SHA_RE.test(s);

interface RawYaml {
  meta?: RawMeta;
  nodes?: Record<string, RawNode>;
}

export function parseGraph(yamlStr: string): Graph {
  const raw = yaml.load(yamlStr) as RawYaml | Record<string, unknown>;

  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid YAML: expected a mapping");
  }

  // Support both new format (meta + nodes) and legacy flat format
  let meta: GraphMeta;
  let rawNodes: Record<string, RawNode>;

  // `meta` beside an empty `nodes:` (null in YAML) is a graph with nothing in it, such as a
  // range with no changes, not a flat one with a node called "meta".
  if (("nodes" in raw && raw.nodes && typeof raw.nodes === "object") || ("meta" in raw && "nodes" in raw && raw.nodes === null)) {
    const r = raw as RawYaml;
    const rawStart = r.meta?.start;

    let customTours: CustomTour[] = [];
    const rawTours = r.meta?.tours;
    if (Array.isArray(rawTours)) {
      customTours = rawTours
        .filter((t) => t && Array.isArray(t.nodes) && t.nodes.length > 0)
        .map((t) => ({ title: t.title || "Custom tour", nodes: t.nodes as string[] }));
    } else if (Array.isArray(r.meta?.tour) && (r.meta!.tour as string[]).length > 0) {
      // backward-compat: single tour/tourTitle fields
      customTours = [{ title: r.meta!.tourTitle || "Custom tour", nodes: r.meta!.tour as string[] }];
    }

    let links: GraphLink[] = [];
    const rawLinks = r.meta?.links;
    if (Array.isArray(rawLinks)) {
      links = rawLinks
        .map((l) => {
          const url = sanitizeLinkUrl(l?.url);
          if (!url) return null;
          const label = (l?.label ?? l?.title ?? "Related graph").toString().trim() || "Related graph";
          return { label, url };
        })
        .filter((l): l is GraphLink => l !== null);
    }

    meta = {
      title: r.meta?.title ?? "Untitled Graph",
      description: r.meta?.description ?? "",
      start: Array.isArray(rawStart) ? rawStart : rawStart ? [String(rawStart)] : [],
      tours: customTours,
      links,
      change: parseChange(r.meta?.change),
      // An undeclared version means the document predates versioning, not that it's current.
      version: declaredVersion(raw) ?? LEGACY_VERSION,
    };
    rawNodes = r.nodes ?? {};
  } else {
    // Legacy flat format - all top-level keys are nodes
    meta = { title: "Untitled Graph", description: "", start: [], tours: [], links: [], version: LEGACY_VERSION };
    rawNodes = raw as Record<string, RawNode>;
  }

  const nodes: Record<string, GraphNode> = {};

  for (const [id, val] of Object.entries(rawNodes)) {
    const { parents, parentRels, parentNotes, parentVia } = parseParents(val?.parents);
    nodes[id] = {
      id,
      title: val?.title ?? id,
      shortTitle: val?.short_title ?? val?.title ?? id,
      emoji: val?.emoji ?? "",
      content: val?.content ?? "",
      parents,
      parentRels,
      parentNotes,
      parentVia,
      outside: parseOutside(val),
      children: [],
      depth: 0,
      height: 0,
      order: typeof val?.order === "number" ? val.order : undefined,
      isGroup: val?.kind === "group",
      group: typeof val?.group === "string" ? val.group : undefined,
      members: [],
    };
  }

  computeMembership(nodes);
  const { roots, leaves } = computeDerived(nodes);

  // If meta.start is empty, default to roots
  if (meta.start.length === 0) {
    meta.start = (roots.length > 0 ? roots : Object.keys(nodes)).slice(0, 1);
  }

  const reach = parseReach((raw as { reach?: unknown }).reach, nodes);
  return { meta, nodes, roots, leaves, ...(reach && { reach }) };
}
