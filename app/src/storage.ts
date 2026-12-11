
// ---------------------------------------------------------------------------
// Local storage constants
// ---------------------------------------------------------------------------

// The website's demo (`--mode site`) keeps its graphs apart: it may be served from an
// origin whose storage an older detangled used, with the same keys and other graphs.
const SITE = import.meta.env.MODE === "site";
const NS = SITE ? "detangled-demo:" : "detangled:";
const GRAPH_PREFIX = `${NS}g:`;
const LOCAL_INDEX_KEY = `${NS}local-index`;

// The demo's graphs ship in the page bundle, so they are held in memory, never copied
// into localStorage: an origin's storage is a few megabytes shared with whatever else
// lives there (the older detangled's data, on detangled.dev), and a demo that wrote its
// graphs there showed only the ones that fitted. Only the index is kept, for the
// "recently opened" order, and the demo works the same if even that cannot be saved.
const memoryGraphs = SITE ? new Map<string, string>() : null;
let memoryIndex: LocalGraphEntry[] | null = null;
if (SITE) {
  // Copies an earlier version of the demo stored, which only take up room now.
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(GRAPH_PREFIX)) localStorage.removeItem(key);
  } catch { /* storage unavailable: nothing to clear */ }
}

// ---------------------------------------------------------------------------
// Graph storage on this device: one key per graph plus an index of titles. The
// detangled CLI's graphs are written here before the first render (localSource.ts).
// ---------------------------------------------------------------------------

export class StorageQuotaError extends Error {
  constructor() {
    super("Device is out of room for saved graphs.");
    this.name = "StorageQuotaError";
  }
}

export interface LocalGraphEntry {
  id: string;
  title: string;
  updatedAt: number;
  /** Set once when the entry is first created — the sidebar's default sort key
      until the graph has actually been opened again. */
  createdAt: number;
  /** Bumped by touchLocalGraphOpened when the graph is navigated into (not on
      every autosave) — this, not updatedAt, drives the sidebar's sort order. */
  lastOpenedAt: number;
}

function readIndex(): LocalGraphEntry[] {
  if (memoryIndex) return [...memoryIndex];
  try {
    const raw = localStorage.getItem(LOCAL_INDEX_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function writeIndex(entries: LocalGraphEntry[]): void {
  if (SITE) {
    memoryIndex = [...entries];
    try { localStorage.setItem(LOCAL_INDEX_KEY, JSON.stringify(entries)); } catch { /* kept in memory */ }
    return;
  }
  localStorage.setItem(LOCAL_INDEX_KEY, JSON.stringify(entries));
}

// Legacy entries written before createdAt/lastOpenedAt existed fall back to
// updatedAt, and further to 0, so they sort as "opened long ago" rather than crashing.
function sortKey(e: LocalGraphEntry): number {
  return e.lastOpenedAt ?? e.createdAt ?? e.updatedAt ?? 0;
}

export function listLocalGraphEntries(): LocalGraphEntry[] {
  return readIndex().sort((a, b) => sortKey(b) - sortKey(a));
}

export function loadLocalGraph(id: string): string | null {
  if (memoryGraphs) return memoryGraphs.get(id) ?? null;
  return localStorage.getItem(GRAPH_PREFIX + id);
}

export function saveLocalGraph(id: string, title: string, yaml: string): void {
  if (memoryGraphs) memoryGraphs.set(id, yaml);
  else try {
    localStorage.setItem(GRAPH_PREFIX + id, yaml);
  } catch (err) {
    if (err instanceof DOMException && err.name === "QuotaExceededError") {
      throw new StorageQuotaError();
    }
    throw err;
  }
  const entries = readIndex();
  const idx = entries.findIndex((e) => e.id === id);
  const now = Date.now();
  if (idx >= 0) {
    entries[idx] = { ...entries[idx], id, title, updatedAt: now };
  } else {
    entries.push({ id, title, updatedAt: now, createdAt: now, lastOpenedAt: now });
  }
  writeIndex(entries);
}

// Marks a graph as opened (navigated into), independent of edits/autosave —
// this is what the sidebar sorts by, so switching between saved graphs reorders
// the list but typing in one doesn't.
export function touchLocalGraphOpened(id: string): void {
  const entries = readIndex();
  const idx = entries.findIndex((e) => e.id === id);
  if (idx < 0) return;
  entries[idx] = { ...entries[idx], lastOpenedAt: Date.now() };
  writeIndex(entries);
}

export function deleteLocalGraph(id: string): void {
  if (memoryGraphs) memoryGraphs.delete(id);
  else localStorage.removeItem(GRAPH_PREFIX + id);
  writeIndex(readIndex().filter((e) => e.id !== id));
}

export function getLocalGraphEntry(id: string): LocalGraphEntry | null {
  return readIndex().find((e) => e.id === id) ?? null;
}
