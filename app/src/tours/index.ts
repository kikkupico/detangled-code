import { topologicalTour } from "./topological";
import { authorDefinedTour } from "./authorDefined";
import type { TourStrategy } from "./types";
import type { CustomTour, Graph } from "../types";

export const TOURS: Record<string, TourStrategy> = {
  topological: topologicalTour,
  authorDefined: authorDefinedTour,
};

// A tour id's raw node sequence — the "custom:<index>" convention plus the built-in
// strategies. `tours` defaults to the graph's authored ones; callers with a session-only
// tour appended (e.g. the quiz review tour) pass their own extended list.
export function resolveTourSequence(graph: Graph, id: string, tours: CustomTour[] = graph.meta.tours): string[] {
  if (id.startsWith("custom:")) {
    const idx = parseInt(id.slice(7), 10);
    const ct = tours[idx];
    if (ct) return ct.nodes.filter((n) => graph.nodes[n]);
  }
  const strategy = TOURS[id] || topologicalTour;
  return strategy.buildSequence(graph);
}

// The tour a graph opens on: its cover-to-cover authored tour (one whose node list names
// every node id but the groups, which the column has no place for: the convention the
// generation prompt calls "cover to cover") if it has one, else the full walkthrough. Picks the first authored tour that
// qualifies, not necessarily tours[0] — cover-to-cover is a convention for tours[0], not
// a guarantee.
export function defaultTourId(graph: Graph): string {
  const allIds = Object.keys(graph.nodes).filter((n) => !graph.nodes[n].isGroup);
  if (allIds.length === 0) return "topological";
  const idx = graph.meta.tours.findIndex((t) => {
    const covered = new Set(t.nodes.filter((n) => graph.nodes[n] && !graph.nodes[n].isGroup));
    return covered.size === allIds.length;
  });
  return idx >= 0 ? `custom:${idx}` : "topological";
}

/**
 * The order a graph READS in under a given tour: the one ordering, rendered by the
 * reading column and walked by the tour transport, so the two cannot disagree about
 * which node is first.
 *
 * The tour's stops come first, then every node it leaves out, in dependency order. A
 * tour may be a route through part of a graph rather than a walk over all of it, and the
 * column is the graph's whole TEXT: a partial tour reorders it, never deletes sections
 * from it.
 *
 * Groups are not in it. The column is a flat list of the graph's content in exactly the
 * order chosen; each section names the groups it sits in, and the map draws them as
 * regions. A column that kept a group's members together under its heading could not
 * show any order but one that runs group by group.
 */
export function tourReadingOrder(graph: Graph, id: string, { tours = graph.meta.tours, testsLast = false }: OrderOptions = {}): string[] {
  const content = (n: string) => !graph.nodes[n]?.isGroup;
  const seq = resolveTourSequence(graph, id, tours).filter(content);
  const named = new Set(seq);
  const rest = topologicalTour.buildSequence(graph).filter((n) => content(n) && !named.has(n));
  const order = [...new Set([...seq, ...rest])];
  if (!testsLast) return order;
  const tests = testIds(graph);
  return [...order.filter((n) => !tests.has(n)), ...order.filter((n) => tests.has(n))];
}

export interface OrderOptions {
  /** The graph's authored tours, or a list with session-only ones appended. */
  tours?: CustomTour[];
  /** Read the tests after everything else, each order keeping its own order among them. */
  testsLast?: boolean;
}

/**
 * The nodes that are tests: those inside the file groups a change summary marks as test
 * files. Empty for any graph without a summary, which has no way to say.
 */
export function testIds(graph: Graph): Set<string> {
  const out = new Set<string>();
  const files = graph.meta.change?.files ?? [];
  const groups = files.filter((f) => f.role === "test" && f.node).map((f) => f.node!);
  const walk = (id: string) => {
    const n = graph.nodes[id];
    if (!n) return;
    if (!n.isGroup) out.add(id);
    for (const m of n.members) walk(m);
  };
  for (const g of groups) walk(g);
  return out;
}

/**
 * The tour's OWN stops, in the order the column puts them in.
 *
 * Not the whole reading order: a tour of three stops is three stops, and a transport
 * reading "1 / 47" because the column has 47 sections would be describing something the
 * reader did not choose. But in the column's order, so that stepping forward always
 * moves down the column and the readout's position means the same thing in both places.
 */
export function tourStops(graph: Graph, id: string, options: OrderOptions = {}): string[] {
  const own = new Set(resolveTourSequence(graph, id, options.tours));
  return tourReadingOrder(graph, id, options).filter((n) => own.has(n));
}

/** A tour's display name, wherever one is shown beside the thing it orders. */
export function tourTitle(graph: Graph, id: string, tours: CustomTour[] = graph.meta.tours): string {
  if (id.startsWith("custom:")) {
    return tours[parseInt(id.slice(7), 10)]?.title || "Custom tour";
  }
  return "Full walkthrough";
}
