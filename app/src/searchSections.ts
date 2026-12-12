// What the map's search box offers for a query: ranking, caps, and how hits are grouped.
// Pure apart from the node index, which graphDetail.ts keeps.
import { parsePrRef } from "../../packages/detangled/src/pr.ts";
import { getNodeIndex, type IndexedNode } from "./graphDetail";
import { byOpened, type MapEntry } from "./mapData";
import type { SearchHit, SearchSection } from "./MapSearch";
import { snippetAround } from "./search";

// How much of the search index reaches the list. Caps rather than a scroll of everything:
// a one-letter query matches most of a library, and a list you have to read is not a
// search result.
const MAX_GRAPH_HITS = 6;
const MAX_NODE_HITS = 24;
const MAX_HITS_PER_GRAPH = 5;
/** The graph being read gets a wider allowance than the rest: it is the one the reader
 *  can already see, so "where else does this come up in here" is the question the box is
 *  most often being asked. */
const MAX_HITS_IN_CURRENT_GRAPH = 10;
/** How many graphs the empty box offers before anything has been typed. */
const MAX_SUGGESTIONS = 5;

/** Prose is searched only from this many characters on. One or two letters appear in
 *  nearly every paragraph in the library, and a list of everything is not a search
 *  result — titles still match from the first keystroke. */
const MIN_TEXT_QUERY = 3;
/** The band a body-only match lands in: below every title match, since a node whose NAME
 *  matches is what someone typing a name meant. */
const TEXT_RANK = 10;

/** Rank of `text` against a lowercased query: an exact prefix beats a word start beats a
 *  match anywhere, and shorter titles win ties. -1 when it doesn't match at all. What
 *  keeps "Alpha" above "The Alpha Particle Problem" for the query "alpha". */
function rankOf(text: string, q: string): number {
  const t = text.toLowerCase();
  const at = t.indexOf(q);
  if (at < 0) return -1;
  if (at === 0) return 0;
  return /\s|[-—:(]/.test(t[at - 1]) ? 1 : 2;
}

/** Rank of an indexed node against a lowercased query: its title, on rankOf's bands, and
 *  failing that the words in its body. Full text rather than titles alone because the
 *  thing a reader half remembers is usually a phrase from the prose, not the heading it
 *  sat under. -1 when neither matches. */
function rankNode(n: IndexedNode, q: string): number {
  const titleRank = rankOf(n.title, q);
  if (titleRank >= 0) return titleRank;
  if (q.length < MIN_TEXT_QUERY) return -1;
  return n.lower.includes(q) ? TEXT_RANK : -1;
}

/** With nothing typed: somewhere to go rather than an empty shell. A map's search box does
 *  this too, since the places you were last are the best guess anyone can make with no
 *  query at all. */
export function suggestions(entries: MapEntry[], openedAt: Record<string, number>): SearchSection[] | null {
  const recent = [...entries].sort(byOpened(openedAt)).slice(0, MAX_SUGGESTIONS);
  if (recent.length === 0) return null;
  return [{
    key: "recent",
    label: "Recent",
    hits: recent.map((e): SearchHit => ({ kind: "graph", entryId: e.id, nodeId: null, title: e.title })),
  }];
}

/** What the reader could go to: what the graph in front of them says, then the graphs
 *  whose names match, then every other node whose title or prose does, each grouped under
 *  the graph it lives in. `currentId` is the graph being read; `prs` is whether a pull
 *  request can be opened from here. */
export function searchSections(
  query: string, entries: MapEntry[], currentId: string | null, prs: boolean,
): SearchSection[] {
  const q = normalized(query);

  // A pull request named in the box — a GitHub URL or owner/name#123 — is offered first:
  // picking it fetches and analyses that PR and puts it on the map.
  const prRef = prs ? parsePrRef(query) : null;
  const prSection: SearchSection[] = prRef
    ? [{ key: "pr", label: "Pull request", hits: [{ kind: "pr", entryId: `pr:${prRef.repo}#${prRef.number}`, nodeId: null, title: `Open ${prRef.repo}#${prRef.number}`, ...prRef }] }]
    : [];

  const graphHits = entries
    .map((e) => ({ e, rank: rankOf(e.title, q) }))
    .filter((r) => r.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.e.title.length - b.e.title.length)
    .slice(0, MAX_GRAPH_HITS)
    .map(({ e }): SearchHit => ({ kind: "graph", entryId: e.id, nodeId: null, title: e.title }));

  // Every node hit in the library, ranked against each other, and only THEN cut to the
  // budget. Spending the budget graph by graph in load order — which is what this did —
  // meant a weak "matched somewhere in the middle of a word" hit in the first graph
  // loaded could push an exact prefix match in the last one off the list entirely. The
  // per-graph cap survives so that one enormous graph can't fill the whole list.
  //
  // The graph on the panel sorts ahead of the rest whatever its hits rank: someone
  // searching while reading is usually searching what they are reading, and a weaker
  // match in the text beside them is still likelier to be the one they meant than a
  // stronger one in a graph they closed last week.
  const perGraph = new Map<string, number>();
  const nodeHits = entries
    .flatMap((e) => (getNodeIndex(e.id) ?? []).map((n) => ({ e, n, rank: rankNode(n, q) })))
    .filter((r) => r.rank >= 0)
    .sort((a, b) =>
      Number(b.e.id === currentId) - Number(a.e.id === currentId) ||
      a.rank - b.rank ||
      a.n.title.length - b.n.title.length)
    .filter((r) => {
      const cap = r.e.id === currentId ? MAX_HITS_IN_CURRENT_GRAPH : MAX_HITS_PER_GRAPH;
      const used = perGraph.get(r.e.id) ?? 0;
      if (used >= cap) return false;
      perGraph.set(r.e.id, used + 1);
      return true;
    })
    .slice(0, MAX_NODE_HITS);

  // Grouped under the graph each one lives in — the shape a map's place search takes —
  // with the graphs in the order their best hit came in.
  const byGraph = new Map<string, { entry: MapEntry; hits: SearchHit[] }>();
  for (const { e, n, rank } of nodeHits) {
    let bucket = byGraph.get(e.id);
    if (!bucket) { bucket = { entry: e, hits: [] }; byGraph.set(e.id, bucket); }
    // A title hit says what it is by its name; a body hit needs the words it was found
    // in, or the row is a title that doesn't contain anything you typed.
    const at = rank === TEXT_RANK ? n.lower.indexOf(q) : -1;
    bucket.hits.push({
      kind: "node",
      entryId: e.id,
      nodeId: n.id,
      title: n.title,
      emoji: n.emoji,
      snippet: at >= 0 ? snippetAround(n.text, at, q.length) : undefined,
    });
  }

  const nodeSections = [...byGraph].map(([id, bucket]): SearchSection => ({
    key: id,
    // Named for what it is rather than by title: the panel beside the list already says
    // which graph that is, and repeating the title there wastes the one line that could
    // tell the reader these hits are the near ones.
    label: id === currentId ? "In this graph" : bucket.entry.title,
    hits: bucket.hits,
  }));

  // What's under the reader's nose first, then the graphs themselves, then everywhere
  // else the words turned up.
  const out: SearchSection[] = [...prSection];
  if (nodeSections[0]?.key === currentId) out.push(nodeSections.shift()!);
  if (graphHits.length > 0) out.push({ key: "graphs", label: "Graphs", hits: graphHits });
  out.push(...nodeSections);
  return out;
}

/** The graphs a query found anything in, by name or inside.
 *
 *  Computed over the whole library rather than off the capped result list: the list is
 *  capped because a list you have to read is not a search result, but the terrain has no
 *  such limit, and a graph going dark because it was the seventh match would be a lie. */
export function graphsMatching(query: string, entries: MapEntry[]): Set<string> {
  const q = normalized(query);
  return new Set(entries
    .filter((e) => rankOf(e.title, q) >= 0 || getNodeIndex(e.id)?.some((n) => rankNode(n, q) >= 0))
    .map((e) => e.id));
}

export const normalized = (query: string) => query.trim().toLowerCase();
