// How a change refers to one it depends on: a fixed vocabulary, strongest first, so an
// edge's kinds sort into the order the viewer reads them in. An edge carries every kind
// the analysis found; the first is the one it is shown as. Absence means a plain link.
export const EDGE_RELS = ["tests", "extends", "calls", "uses", "uses-type", "imports", "re-exports", "names"] as const;
export type EdgeRel = (typeof EDGE_RELS)[number];

/** One place outside the change that uses a changed declaration, as the CLI found it. */
export interface OutsideUse {
  /** `use` does something with it, `type` only names it or its class, `test` is in a test. */
  as: "use" | "type" | "test";
  rel?: EdgeRel;
  path: string;
  line: number;
  /** The declaration the use is in. */
  within?: string;
  code: string;
}

/** One unchanged place the change reaches: code that uses it, or uses code that does. */
export interface ReachPlace {
  id: string;
  /** 1 for code that uses the change itself, 2 for code that uses that, and so on. */
  ring: number;
  path: string;
  line: number;
  within?: string;
  code: string;
  /** Nodes of the graph for the first ring, then places of the ring before. */
  uses: string[];
}

export interface Reach {
  places: ReachPlace[];
  /** Code files in the whole repository; missing from graphs made before it was counted. */
  files?: number;
  capped: boolean;
}

export interface Outside {
  /** How many there are of each; `uses` may list fewer. */
  counts: Record<OutsideUse["as"], number>;
  uses: OutsideUse[];
  /** The change deletes the declaration. */
  deleted: boolean;
  /** Not every file that could use it was read. */
  capped: boolean;
}

export interface GraphNode {
  id: string;
  title: string;
  shortTitle: string;
  emoji: string;
  content: string;
  parents: string[];
  parentRels?: Record<string, EdgeRel[]>; // parent id -> its kinds, strongest first; only typed entries present
  parentNotes?: Record<string, string>; // parent id -> one-clause justification; typed edges only
  /** parent id -> the class the code names, for a parent that is a member of it and is not
   *  itself named. Naming a class links to each of its changed members. */
  parentVia?: Record<string, string>;
  /** What uses it from outside the change; missing when that was not looked for. */
  outside?: Outside;
  children: string[];
  depth: number; // longest path from a root to this node
  height: number; // longest path from this node to a leaf
  order?: number; // optional temporal ordering hint
  isGroup: boolean; // from `kind: group` — a content-less container of member nodes
  group?: string; // raw membership target as authored (may be dangling/invalid — lint warns)
  members: string[]; // DERIVED: ids whose valid membership points here ([] on non-groups)
  groupPath?: string[]; // DERIVED: valid ancestor group chain, outermost-first (layout clusters on it)
}

export interface CustomTour {
  title: string;
  nodes: string[];
}

export interface GraphLink {
  label: string; // custom relationship label, e.g. "Detailed", "Summary", "Alternate viewpoint"
  url: string; // sanitized at parse time — only http(s) or root-relative URLs survive
}

/** One file of a change, as the CLI counted it. */
export interface ChangeFile {
  path: string;
  status: "added" | "deleted" | "modified" | "renamed";
  added: number;
  removed: number;
  /** Changed declarations in the file; 0 for files the analyzer doesn't read as code. */
  decls: number;
  role: "source" | "test" | "types" | "other";
  binary: boolean;
  /** The node to open for this file: its group, or its one node. */
  node?: string;
}

/** What a graph made by the `detangled` CLI was made from (meta.change). */
export interface ChangeInfo {
  label: string;
  base: string;
  head?: string;
  /** Set for a GitHub pull request. */
  pr?: { repo: string; number: number; url: string };
  dependencies?: number;
  files: ChangeFile[];
}

export interface GraphMeta {
  title: string;
  description: string;
  start: string[];
  tours: CustomTour[]; // author-defined tours (empty if none)
  links: GraphLink[]; // links to related graphs (empty if none)
  change?: ChangeInfo;
  /** Resolved YAML format version: the declared `meta.version`, or 1 for the documents
      written before the format was versioned. Always present after parsing — see
      formatVersion.ts for what each version means. */
  version: number;
}

export interface GroupBox {
  groupId: string;
  title: string;
  shortTitle: string;
  emoji: string;
  memberIds: string[]; // visible view-graph ids inside this box (transitive) — drives the bbox
  parents: string[]; // the group's OWN DAG parents, mapped to visible view nodes (drawn as border edges)
  children: string[]; // same, child direction
  // DAG parents that are themselves expanded boxes (not view nodes, so mapParents drops
  // them) — drawn as border-to-border edges. Ancestor/descendant boxes are excluded:
  // an edge into a blob you're nested inside has no sensible border-to-border rendering.
  boxParents: string[];
  boxChildren?: string[];
  order?: number;
  nesting: number; // 0 = outermost box; padding tier and paint order
}

export interface Graph {
  meta: GraphMeta;
  nodes: Record<string, GraphNode>;
  roots: string[]; // nodes with no parents
  leaves: string[]; // nodes with no children
  reach?: Reach;
  boxes?: GroupBox[]; // expanded group containers with group-level DAG links
}

