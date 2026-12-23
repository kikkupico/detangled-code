import { useCallback, useMemo, useState, forwardRef, lazy, Suspense } from "react";
import Markdown, { defaultUrlTransform, type Components } from "react-markdown";
import type { EdgeRel, Graph, GraphNode } from "./types";
import { REL_STYLES } from "./edgeRelStyles";
import { splitWhere } from "./changeRows";
import "./NodePane.css";

// Widgets (```widget fences) are rare, and WidgetBlock pulls in DOMPurify —
// lazy-load it so readers of widget-free graphs pay no bundle cost.
const WidgetBlock = lazy(() => import("./WidgetBlock"));
import CodeBlock from "./CodeBlock";

// Node hyperlinks: authors link to another node by writing [label](node:<id>)
// in markdown content. The custom scheme bypasses react-markdown's URL
// sanitizer (which would otherwise strip the unknown protocol to "").
const NODE_HREF_PREFIX = "node:";
function nodeUrlTransform(url: string) {
  return url.startsWith(NODE_HREF_PREFIX) ? url : defaultUrlTransform(url);
}

// A node's in- or out-links as a row of chips behind a word: "Uses" for parents, "Used by"
// for children. The label says what the row is on sight, and the map beside the prose
// already shows the shape of the neighborhood.
//
// A typed edge says how the child refers to the parent, so each chip reads as a sentence
// with the right subject. In "Uses" this node is the subject and the verb comes first
// ("uses type RetryFn"); in "Used by" the other node is, and the verb follows ("createClient
// names it"). A plain "uses" goes unsaid in the "Uses" row, which already says it.
const USED_BY: Record<EdgeRel, string> = {
  tests: "tests it",
  extends: "extends it",
  calls: "calls it",
  uses: "uses it",
  "uses-type": "uses it as a type",
  imports: "imports it",
  "re-exports": "re-exports it",
  names: "names it",
};

/** The members of one class a change is linked to only because it names the class. */
interface ClassUse {
  name: string;
  /** The class's own change, when it has one. */
  cls?: GraphNode;
  members: GraphNode[];
}

/** A row's links, with those that come from naming a class gathered into one entry where
 *  the first of them stood. Even a single member: a link to it would say the change uses
 *  that member, and it doesn't name it. */
function gatherClasses(nodes: GraphNode[], self: GraphNode): (GraphNode | ClassUse)[] {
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

function RelKind({ rels, label }: { rels: EdgeRel[]; label: string }) {
  return (
    <span
      className="node-link-rel"
      style={{ "--rel-color": REL_STYLES[rels[0]].color } as React.CSSProperties}
      title={rels.length > 1 ? rels.map((r) => REL_STYLES[r].label).join(", ") : undefined}
    >
      <span className="node-link-rel-kind">{label}</span>
    </span>
  );
}

/** "uses type Parameter · 7 changed members", which open into a link each. */
function ClassUseEntry({ use, rels, onSelect }: { use: ClassUse; rels?: EdgeRel[]; onSelect?: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const { name, cls, members } = use;
  const link = (n: GraphNode) => (
    <button key={n.id} className="node-link" onClick={() => onSelect?.(n.id)}>
      {n.emoji && <span>{n.emoji}</span>} {n.shortTitle}
    </button>
  );
  return (
    <span className="node-link-wrap node-class-use">
      {rels && rels[0] !== "uses" && <RelKind rels={rels} label={REL_STYLES[rels[0]].label} />}
      {cls ? link(cls) : <span className="node-class-name">{name}</span>}
      <button type="button" className="node-class-members" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {members.length} changed member{members.length === 1 ? "" : "s"}
      </button>
      {open && members.map(link)}
    </span>
  );
}

function NavRow({
  nodes,
  direction,
  self,
  onSelect,
}: {
  nodes: GraphNode[];
  direction: "up" | "down";
  /** The node this row belongs to — supplies the typed-edge rel/note for each link. */
  self: GraphNode;
  onSelect?: (id: string) => void;
}) {
  if (nodes.length === 0) return null;

  // A rel is stored on the CHILD, keyed by parent id — so which side of the pair holds the
  // annotation flips with the row's direction.
  const relSource = (n: GraphNode) => (direction === "up" ? self : n);
  const relKey = (n: GraphNode) => (direction === "up" ? n.id : self.id);

  return (
    <div className={`node-nav node-nav--${direction}`}>
      <span className="node-nav-label">{direction === "up" ? "Uses" : "Used by"}</span>
      {(direction === "up" ? gatherClasses(nodes, self) : nodes).map((n) => {
        if (!("id" in n)) {
          const first = n.cls ?? n.members[0];
          return <ClassUseEntry key={`${first.id}-class`} use={n} rels={self.parentRels?.[first.id]} onSelect={onSelect} />;
        }
        const src = relSource(n);
        const key = relKey(n);
        // Shown as its strongest kind; the rest are a hover away.
        const rels = src.parentRels?.[key];
        const rel = rels?.[0];
        // Linked through its class: what the other change uses is the class, not this.
        const via = src.parentVia?.[key];
        const note = rel ? src.parentNotes?.[key] : undefined;
        const chip = (
          <button className="node-link" onClick={() => onSelect?.(n.id)}>
            {n.emoji && <span>{n.emoji}</span>} {n.shortTitle}
          </button>
        );
        if (!rel) return <span key={n.id}>{chip}</span>;
        // How one change refers to the other, and where a name was found, reads beside the
        // link: the column says what the map's edges only draw.
        const style = { "--rel-color": REL_STYLES[rel].color } as React.CSSProperties;
        const title = rels!.length > 1 ? rels!.map((r) => REL_STYLES[r].label).join(", ") : undefined;
        const noteEl = note && <span className="node-link-rel-note">{note}</span>;
        if (direction === "up") {
          return (
            <span key={n.id} className="node-link-wrap">
              {rel !== "uses" && (
                <span className="node-link-rel" style={style} title={title}>
                  <span className="node-link-rel-kind">{REL_STYLES[rel].label}</span>
                </span>
              )}
              {chip}
              {noteEl && <span className="node-link-rel">{noteEl}</span>}
            </span>
          );
        }
        return (
          <span key={n.id} className="node-link-wrap">
            {chip}
            <span className="node-link-rel" style={style} title={title}>
              <span className="node-link-rel-kind">{via ? USED_BY[rel].replace(/\bit\b/, () => via) : USED_BY[rel]}</span>
              {noteEl}
            </span>
          </span>
        );
      })}
    </div>
  );
}

/** One step of a section's ancestry, as the breadcrumb renders it. */
export interface Crumb {
  id: string;
  title: string;
}

// How many characters of breadcrumb fit on one line of the eyebrow. Measured, not
// guessed: the tracked 10.5px caps run 8.35px per character, and the eyebrow has ~540px
// once its leading tick is paid for. Narrower panes wrap rather than overflow, so one
// number for every width is good enough.
const CRUMB_BUDGET = 64;

// A section's ancestry as links: Outer › Middle › Parent. Deep graphs would push the
// eyebrow onto a second line, so the OUTERMOST crumbs collapse into a leading ellipsis
// first — the group a section sits in directly is the one worth keeping.
function Breadcrumb({ path, onSelect }: { path: Crumb[]; onSelect?: (id: string) => void }) {
  if (path.length === 0) return null;

  let shown = path;
  while (
    shown.length > 1 &&
    shown.reduce((n, c) => n + c.title.length + 3, 0) > CRUMB_BUDGET
  ) {
    shown = shown.slice(1);
  }
  const hidden = path.slice(0, path.length - shown.length);

  return (
    <>
      {hidden.length > 0 && (
        <>
          <button
            type="button"
            className="node-crumb node-crumb--more"
            title={hidden.map((c) => c.title).join(" › ")}
            aria-label={`Show outer groups: ${hidden.map((c) => c.title).join(", ")}`}
            onClick={() => onSelect?.(hidden[hidden.length - 1].id)}
          >
            …
          </button>
          <span className="node-crumb-sep" aria-hidden="true">›</span>
        </>
      )}
      {shown.map((c, i) => (
        <span key={c.id} className="node-crumb-wrap">
          {i > 0 && <span className="node-crumb-sep" aria-hidden="true">›</span>}
          <button type="button" className="node-crumb" onClick={() => onSelect?.(c.id)}>
            {c.title}
          </button>
        </span>
      ))}
    </>
  );
}

// The markdown content block shared by node sections and group summaries.
function NodeContent({
  content,
  graph,
  onSelect,
}: {
  content: string;
  graph: Graph;
  onSelect?: (id: string) => void;
}) {
  const markdownComponents = useMemo<Components>(
    () => ({
      // `node` is react-markdown's AST node — drop it so it isn't spread onto the DOM anchor
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      a({ href, children, node, ...rest }) {
        if (href && href.startsWith(NODE_HREF_PREFIX)) {
          const targetId = href.slice(NODE_HREF_PREFIX.length);
          if (graph.nodes[targetId]) {
            return (
              <button
                type="button"
                className="node-content-link"
                onClick={() => onSelect?.(targetId)}
              >
                {children}
              </button>
            );
          }
          // Broken node reference — show the label as plain text, not a dead link
          return <span className="node-content-link node-content-link--broken">{children}</span>;
        }
        return (
          <a href={href} target="_blank" rel="noopener noreferrer" {...rest}>
            {children}
          </a>
        );
      },
      // Fences arrive as <pre><code class="language-x">raw source</code></pre>.
      // ```widget fences route to the sanitized inline or sandboxed widget
      // renderer. Overriding `pre` (not `code`) avoids invalid div-in-pre nesting. A block
      // that can't be parsed renders as the plain code block it already is — a malformed
      // fence never costs the reader the section.
      pre({ node, children, ...rest }) {
        const codeEl = node?.children?.[0];
        if (codeEl?.type === "element" && codeEl.tagName === "code") {
          const cls = codeEl.properties?.className;
          const classes = Array.isArray(cls) ? cls : typeof cls === "string" ? [cls] : [];
          const source = codeEl.children
            .filter((c) => c.type === "text")
            .map((c) => c.value)
            .join("");
          if (classes.includes("language-widget")) {
            return (
              <Suspense fallback={null}>
                <WidgetBlock source={source} />
              </Suspense>
            );
          }
          // Highlighted code, and diffs with their file's grammar (see CodeBlock). The
          // fence's info string after the language arrives as `data.meta`.
          const langClass = classes.find((c) => typeof c === "string" && c.startsWith("language-"));
          const meta = (codeEl.data as { meta?: unknown } | undefined)?.meta;
          return (
            <CodeBlock
              code={source}
              lang={typeof langClass === "string" ? langClass.slice("language-".length) : undefined}
              meta={typeof meta === "string" ? meta : undefined}
            />
          );
        }
        return <pre {...rest}>{children}</pre>;
      },
    }),
    [graph, onSelect]
  );

  // The prose itself, held as a memoised ELEMENT rather than rendered inline.
  //
  // react-markdown parses its document on every render — there is no memo inside it — and
  // the map's details panel is a sibling of the canvas, so it re-renders on every frame of
  // every pan. Holding the element means React sees the same reference and skips the
  // subtree entirely; the things that can actually change what it says are the
  // dependencies.
  const body = useMemo(() => (
    <Markdown
      urlTransform={nodeUrlTransform}
      components={markdownComponents}
    >{content}</Markdown>
  ), [content, markdownComponents]);

  return <div className="node-content">{body}</div>;
}

interface Props {
  node: GraphNode;
  graph: Graph;
  parents?: GraphNode[];
  children?: GraphNode[];
  /** Follow a link to `id`, out of the section `from`. */
  onSelect?: (id: string, from: string) => void;
  /** Ancestor groups, outermost-first — the section's eyebrow, rendered as links. */
  groupPath?: Crumb[];
}

const NodePane = forwardRef<HTMLElement, Props>(function NodePane(
  { node, graph, parents = [], children = [], onSelect: onFollow, groupPath = [] },
  ref
) {
  // Stable, because the prose is re-parsed whenever it changes (see NodeContent).
  const onSelect = useCallback((id: string) => onFollow?.(id, node.id), [onFollow, node.id]);

  // The head block is the section's opening line: which group it sits in, and where the
  // reader arrived from. When a node has neither, there is no head.
  const head = groupPath.length + parents.length;

  // A change's size goes beside its title. Its path isn't repeated here: the breadcrumb
  // names the file and the diff's hunk headers give the path and lines. Hovering the
  // counts gives it exactly.
  const change = node.isGroup ? null : splitWhere(node.content);

  return (
    <section
      className="node-section"
      ref={ref}
      data-node-id={node.id}
    >
      {head > 0 && (
        <div className="node-head">
          {groupPath.length > 0 && (
            <nav className="node-eyebrow" aria-label="Groups this node belongs to">
              <Breadcrumb path={groupPath} onSelect={onSelect} />
            </nav>
          )}
          <NavRow nodes={parents} direction="up" self={node} onSelect={onSelect} />
        </div>
      )}

      <div className="node-body">
        <h2 className="node-title">
          {node.emoji && <span className="node-emoji">{node.emoji}</span>}
          {node.title}
          {change && (
            <>
              {" "}
              <span className="node-counts" title={change.where}>
                <span className="node-counts-add">+{change.added}</span>{" "}
                <span className="node-counts-del">−{change.removed}</span>
              </span>
            </>
          )}
        </h2>
        <NodeContent content={change ? change.rest : node.content} graph={graph} onSelect={onSelect} />
        <NavRow nodes={children} direction="down" self={node} onSelect={onSelect} />
      </div>
    </section>
  );
});

export default NodePane;
