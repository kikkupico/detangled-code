// ---------------------------------------------------------------------------
// The graphs on the map, held in memory for this page. Nothing is kept in the browser.
//
// They come from one JSON list at startup: the `detangled` CLI's /api/local/graphs,
// which is its on-disk library (localSource.ts), or on the website the demo's data file
// (demoSource.ts). A pull request opened from the viewer is saved to that library by the
// CLI and added here, so a reload finds it again by asking the CLI.
// ---------------------------------------------------------------------------

export interface LocalGraphEntry {
  id: string;
  title: string;
  updatedAt: number;
  /** Set once when the entry is first added: what the list is sorted by. Which graph was
      opened when, on this page, is the map's to know (MapView's `openedAt`). */
  createdAt: number;
}

const graphs = new Map<string, string>();
let index: LocalGraphEntry[] = [];

export function listLocalGraphEntries(): LocalGraphEntry[] {
  return [...index].sort((a, b) => b.createdAt - a.createdAt);
}

export function loadLocalGraph(id: string): string | null {
  return graphs.get(id) ?? null;
}

export function saveLocalGraph(id: string, title: string, yaml: string): void {
  graphs.set(id, yaml);
  const now = Date.now();
  const idx = index.findIndex((e) => e.id === id);
  if (idx >= 0) index[idx] = { ...index[idx], title, updatedAt: now };
  else index.push({ id, title, updatedAt: now, createdAt: now });
}

/** Takes a graph out of the list, and returns it for putting back. */
export function takeLocalGraph(id: string): { entry: LocalGraphEntry; yaml: string } | null {
  const entry = index.find((e) => e.id === id);
  const yaml = graphs.get(id);
  index = index.filter((e) => e.id !== id);
  graphs.delete(id);
  return entry && yaml !== undefined ? { entry, yaml } : null;
}

export function putBackLocalGraph({ entry, yaml }: { entry: LocalGraphEntry; yaml: string }): void {
  if (graphs.has(entry.id)) return; // opened again in the meantime
  graphs.set(entry.id, yaml);
  index.push(entry);
}

// Why the list could not be read at startup, if it couldn't: the map says so instead of
// saying there are no graphs.
let loadError: string | null = null;
export const getLoadError = (): string | null => loadError;
export function setLoadError(message: string): void { loadError = message; }

/** Replaces everything with `list`, which comes most recent first: the order is kept by
 *  giving each entry a time one step older than the one before it. */
export function setLocalGraphs(list: { id: string; title: string; yaml: string }[]): void {
  graphs.clear();
  const now = Date.now();
  index = list.map((g, i) => {
    graphs.set(g.id, g.yaml);
    const t = now - i;
    return { id: g.id, title: g.title, updatedAt: t, createdAt: t };
  });
}

// Earlier versions kept their graphs, an index and a shape cache in localStorage. On the
// website, under its own prefix, that is the demo's data, now dead weight in a visitor's
// storage, so it is removed once. Nothing is written back. The local viewer leaves its
// old keys alone: they may hold graphs from before the CLI kept a library.
if (import.meta.env.MODE === "site") {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith("detangled-demo:")) localStorage.removeItem(key);
  } catch { /* storage unavailable: nothing to clear */ }
}
