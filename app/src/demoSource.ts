// The website's demo: the viewer with no `detangled` server behind it. The showcase pull
// requests were analysed ahead of time (packages/detangled/scripts/showcase.mjs) and ship
// with the page; before the first render they go into device storage, where the map finds
// them as it finds the graphs the CLI hands over.
//
// Only the `site` build imports this module (see main.tsx), so the viewer that `detangled`
// serves carries none of it.
import { getLocalGraphEntry, loadLocalGraph, saveLocalGraph } from "./storage";
import { SHOWCASE } from "./demo/showcase";

const graphs = import.meta.glob<string>("./demo/graphs/*.yaml", { query: "?raw", import: "default", eager: true });

export function loadDemoGraphs(): void {
  for (const pr of SHOWCASE) {
    const yaml = graphs[`./demo/graphs/${pr.id}.yaml`];
    if (!yaml) continue;
    // Held in memory (see storage.ts), so this cannot run out of room. The index entry
    // is kept as it was, so a returning visitor's "recently opened" order survives.
    if (loadLocalGraph(pr.id) === yaml && getLocalGraphEntry(pr.id)?.title === pr.graphTitle) continue;
    saveLocalGraph(pr.id, pr.graphTitle, yaml);
  }
}
