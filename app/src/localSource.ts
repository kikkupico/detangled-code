// Graphs handed over by the `detangled` CLI.
//
// `detangled --open` serves this app next to /api/local/graphs: one Detangled graph per
// range it analysed. Before the first render they are written into device storage, where
// the map knows how to find them. When the run says it replaces
// the set (`--open` does, `detangled app` doesn't), ranges from an earlier run that it no
// longer serves are removed, so the map shows what the CLI is showing.
import { deleteLocalGraph, listLocalGraphEntries, saveLocalGraph } from "./storage";
import { api, hasApi } from "./api";

export const LOCAL_PREFIX = "detangled-";

interface LocalGraph { id: string; title: string; yaml: string }

export async function loadLocalGraphs(): Promise<void> {
  if (!hasApi()) return; // not served by the CLI (e.g. the Vite dev server): nothing to load
  let graphs: LocalGraph[];
  let replace: boolean;
  try {
    ({ graphs, replace = false } = await api<{ graphs: LocalGraph[]; replace?: boolean }>("/api/local/graphs"));
  } catch {
    return; // not served by the CLI (e.g. the Vite dev server): nothing to load
  }
  const served = new Set(graphs.map((g) => g.id));
  if (replace) {
    for (const e of listLocalGraphEntries()) {
      if (e.id.startsWith(LOCAL_PREFIX) && !served.has(e.id)) deleteLocalGraph(e.id);
    }
  }
  for (const g of graphs) saveLocalGraph(g.id, g.title, g.yaml);
}
