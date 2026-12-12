// On-demand "what's actually inside this graph" for the map screen's zoomed-in tiers
// (MapView.tsx): computes each graph's detail (detailLayout.ts) and its searchable nodes
// when they are first wanted, a few at a time, and keeps them.
//
// Deliberately NOT part of mapData.ts: a shape is derived geometry with no content in it,
// where a GraphDetail carries the whole parsed Graph, every node's title AND its prose,
// because the map's details panel reads a node's content straight out of it. It lives in
// a module-level Map for the life of the page and is never written to the browser's
// storage.
//
// It's also lazy in the Google Maps sense: a graph's detail is fetched only once the
// reader has zoomed far enough that it would be visible, so the common case — glancing
// at the map and reading one region's card — never lays out anything beyond what mapData
// already needed for the blob.
import { computeDetail, type GraphDetail } from "./detailLayout";
import type { MapEntry } from "./mapData";
import { parseGraph } from "./parseGraph";
import { plainish } from "./search";
import { loadLocalGraph } from "./storage";
import type { Graph } from "./types";

/** One searchable node, for the map's search box. Still the cheap projection of a graph
 *  — a parse and a regex strip per node, where laying the same graph out and tracing it
 *  costs hundreds of times more — which is what lets search fan out across the whole
 *  library and stay responsive between keystrokes.
 *
 *  It carries the node's prose as well as its title, because a reader looking for a half
 *  remembered passage has only the words in it to go on. It lives as the details cache
 *  does: in memory only, dropped on clearDetail. */
export interface IndexedNode {
  id: string;
  title: string;
  emoji: string;
  /** The body, markdown stripped (search.ts's plainish) — what a snippet is cut from. */
  text: string;
  /** `text` lowercased once at index time, so a keystroke is one indexOf per node and
   *  allocates nothing. */
  lower: string;
}

/** Searchable nodes per graph — titles and prose. Populated either on its own
 *  (requestNodeIndex) or as a by-product of a full detail, which has already parsed
 *  everything it needs. */
function indexNodes(graph: Graph): IndexedNode[] {
  const out: IndexedNode[] = [];
  for (const n of Object.values(graph.nodes)) {
    // Groups are containers, not places: the map draws no node for one, so a search hit
    // on a group would have nothing to fly to. A graph's regions are reachable from its
    // card instead.
    if (n.isGroup) continue;
    const text = plainish(n.content);
    out.push({ id: n.id, title: n.shortTitle || n.title, emoji: n.emoji, text, lower: text.toLowerCase() });
  }
  return out;
}

const cache = new Map<string, GraphDetail>();
const index = new Map<string, IndexedNode[]>();
const inFlight = new Set<string>();
const indexInFlight = new Set<string>();
/** Ids whose load failed — remembered so a broken graph isn't re-fetched on every
 *  wheel tick for the rest of the session. */
const failed = new Set<string>();
const queue: { entry: MapEntry; want: "detail" | "index"; onReady: (id: string) => void }[] = [];
let active = 0;

/** Small enough that panning around at high zoom doesn't lay out a burst of graphs,
 *  large enough that a screenful of graphs fills in without visible serialization. */
const CONCURRENCY = 3;

export function getDetail(id: string): GraphDetail | null {
  return cache.get(id) ?? null;
}

/** This graph's searchable nodes, or null if they haven't been fetched yet. */
export function getNodeIndex(id: string): IndexedNode[] | null {
  return index.get(id) ?? null;
}

/** Whether this graph's searchable nodes are as loaded as they will ever get — indexed, or
 *  known-unreachable. What tells the search box whether an empty result is "nothing
 *  matched" or "still looking". */
export function nodeIndexSettled(id: string): boolean {
  return index.has(id) || cache.has(id) || failed.has(id);
}

async function fetchYaml(entry: MapEntry): Promise<string | null> {
  return loadLocalGraph(entry.id);
}

function pump(): void {
  while (active < CONCURRENCY && queue.length > 0) {
    const { entry, want, onReady } = queue.shift()!;
    active++;
    void (async () => {
      try {
        const yaml = await fetchYaml(entry);
        if (yaml === null) {
          failed.add(entry.id);
        } else if (want === "detail") {
          const detail = computeDetail(yaml, entry.source);
          cache.set(entry.id, detail);
          // Free: the parse this needed is the same parse the index would have done.
          index.set(entry.id, indexNodes(detail.graph));
        } else {
          index.set(entry.id, indexNodes(parseGraph(yaml)));
        }
      } catch {
        // Expired, deleted, offline, or unparseable — the blob keeps rendering, which
        // is a fine floor. Marked failed so we don't retry it every frame.
        failed.add(entry.id);
      } finally {
        active--;
        (want === "detail" ? inFlight : indexInFlight).delete(entry.id);
        onReady(entry.id);
        pump();
      }
    })();
  }
}

/** Ensures `entry`'s detail is loading (or already loaded); `onReady` fires once when
 *  this particular request settles, success or not. Safe to call every frame — repeat
 *  calls for an id that's cached, in flight, or known-broken are no-ops. */
export function requestDetail(entry: MapEntry, onReady: (id: string) => void): void {
  if (cache.has(entry.id) || inFlight.has(entry.id) || failed.has(entry.id)) return;
  inFlight.add(entry.id);
  queue.push({ entry, want: "detail", onReady });
  pump();
}

/** Ensures `entry`'s node titles are loading (or already loaded). Same contract as
 *  requestDetail, and the same fetch — only the compute differs, which is the whole
 *  point: parsing a graph for its titles is ~0.2ms where a full detail is 4-110ms, and
 *  search fans this out across every graph on the map at once.
 *
 *  Skipped when a full detail is already on its way, since that fills the index too. The
 *  reverse isn't true — a detail requested while an index is in flight refetches rather
 *  than waiting, because the detail is what a reader is actually being made to wait for. */
export function requestNodeIndex(entry: MapEntry, onReady: (id: string) => void): void {
  if (index.has(entry.id) || cache.has(entry.id)) return;
  if (indexInFlight.has(entry.id) || inFlight.has(entry.id) || failed.has(entry.id)) return;
  indexInFlight.add(entry.id);
  queue.push({ entry, want: "index", onReady });
  pump();
}

/** Drops one graph, for when it has left the map or been replaced by a newer reading of
 *  itself: its old geometry and node index would otherwise stand. */
export function dropDetail(id: string): void {
  cache.delete(id);
  index.delete(id);
  failed.delete(id);
  for (let i = queue.length - 1; i >= 0; i--) {
    if (queue[i].entry.id !== id) continue;
    (queue[i].want === "detail" ? inFlight : indexInFlight).delete(id);
    queue.splice(i, 1);
  }
}

/** Drops everything. */
export function clearDetail(): void {
  cache.clear();
  index.clear();
  failed.clear();
  // Queued ids never reach pump's `finally`, so they have to be released here — leaving
  // one in `inFlight` would make requestDetail skip it for the life of the tab, and that
  // graph would never show its interior again.
  for (const q of queue) (q.want === "detail" ? inFlight : indexInFlight).delete(q.entry.id);
  queue.length = 0;
}
