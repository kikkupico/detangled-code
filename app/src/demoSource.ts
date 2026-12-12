// The website's demo: the viewer with no `detangled` server behind it. The showcase pull
// requests were analysed ahead of time (packages/detangled/scripts/showcase.mjs) and ship
// as one data file, /demo/graphs.json (written by vite.config.ts), read once at startup
// and held in memory. The browser keeps nothing.
//
// Only the `site` build imports this module (see main.tsx), so the viewer that `detangled`
// serves carries none of it.
import { setLoadError, setLocalGraphs } from "./storage";

export async function loadDemoGraphs(): Promise<void> {
  try {
    const res = await fetch("/demo/graphs.json");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    setLocalGraphs(await res.json());
  } catch (e) {
    // offline or blocked: the map opens empty and says why, with the demo hint in the drawer
    setLoadError(e instanceof Error ? e.message : String(e));
  }
}
