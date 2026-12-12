// Graphs handed over by the `detangled` CLI.
//
// `detangled app` and `detangled --open` serve this app next to /api/local/graphs: the
// CLI's whole library, kept on disk (packages/detangled/src/library.ts), most recently
// saved first. It is read once at startup and held in memory; the browser keeps nothing.
import { setLoadError, setLocalGraphs } from "./storage";
import { api, hasApi } from "./api";

interface LocalGraph { id: string; title: string; yaml: string }

export async function loadLocalGraphs(): Promise<void> {
  if (!hasApi()) return; // not served by the CLI (e.g. the Vite dev server): nothing to load
  try {
    const { graphs } = await api<{ graphs: LocalGraph[] }>("/api/local/graphs");
    setLocalGraphs(graphs);
  } catch (e) {
    setLoadError(e instanceof Error ? e.message : String(e));
  }
}
