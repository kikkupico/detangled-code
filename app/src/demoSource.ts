// The website's demo: the viewer with no `detangled` server behind it. The showcase pull
// requests were analysed ahead of time (packages/detangled/scripts/showcase.mjs) and ship
// as one data file, /demo/graphs.json (written by vite.config.ts), read once at startup
// and held in memory. The browser keeps nothing.
//
// Only the `site` build imports this module (see main.tsx), so the viewer that `detangled`
// serves carries none of it.
import { setLocalGraphs } from "./storage";

export async function loadDemoGraphs(): Promise<void> {
  try {
    const res = await fetch("/demo/graphs.json");
    if (res.ok) setLocalGraphs(await res.json());
  } catch {
    // offline or blocked: the map opens empty, with the demo hint in the drawer
  }
}
