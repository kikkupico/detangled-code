// The viewer's library: every graph opened through the CLI, kept on disk so the browser
// keeps nothing. Pull requests opened from the viewer and ranges opened with `--open`
// are saved here, and the viewer reads the whole library from the server on each load,
// so `detangled app` shows everything opened before, in any browser and on any port.
//
// One JSON file per graph, named by its id. Ids are the CLI's own (`pr-…`,
// `detangled-<hash>`), made of letters, digits and dashes, so they are safe as file names.
//
// A file's own time is when its graph was last opened, and `savedAt` inside it when it was
// last analysed: the first decides what has gone unused, the second the order of the list.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { LocalGraph } from './serve.js';

export interface Saved extends LocalGraph { savedAt: number }

/** Where the library lives: user data, not cache, since clearing it loses the list. */
export function libraryDir(): string {
  return process.env.DETANGLED_LIBRARY
    ?? join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'detangled', 'library');
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,200}$/;

export const safeId = (id: unknown): id is string => typeof id === 'string' && SAFE_ID.test(id);

function fileOf(id: string, dir: string): string {
  if (!safeId(id)) throw new Error(`bad graph id: ${id}`);
  return join(dir, `${id}.json`);
}

/** Saves a graph, as of now unless `savedAt` says when: one put back keeps its place. */
export function saveGraph(g: LocalGraph & { savedAt?: number }, dir = libraryDir()): void {
  const file = fileOf(g.id, dir);
  mkdirSync(dir, { recursive: true });
  // Written aside and renamed, so a reader never sees half a file.
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ id: g.id, title: g.title, yaml: g.yaml, savedAt: g.savedAt ?? Date.now() } satisfies Saved));
  renameSync(tmp, file);
}

/** The whole library, most recently saved first. A file that can't be read is skipped. */
export function listGraphs(dir = libraryDir()): LocalGraph[] {
  if (!existsSync(dir)) return [];
  const out: Saved[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const g = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Saved;
      if (typeof g.id === 'string' && typeof g.title === 'string' && typeof g.yaml === 'string') out.push(g);
    } catch { /* a damaged entry is left out, not fatal */ }
  }
  return out.sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0)).map(({ id, title, yaml }) => ({ id, title, yaml }));
}

/** Drops every graph whose id `drop` accepts. */
export function removeGraphs(drop: (id: string) => boolean, dir = libraryDir()): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.json') && drop(name.slice(0, -5))) rmSync(join(dir, name), { force: true });
  }
}

/** Takes one graph out of the library, and returns it for putting back. */
export function takeGraph(id: string, dir = libraryDir()): Saved | null {
  const file = fileOf(id, dir);
  if (!existsSync(file)) return null;
  let g: Saved | null = null;
  try { g = JSON.parse(readFileSync(file, 'utf8')) as Saved; } catch { /* damaged: nothing to put back */ }
  rmSync(file, { force: true });
  return g;
}

/** Notes that a graph was opened, which is what keeps it from being cleaned up. */
export function touchGraph(id: string, dir = libraryDir()): void {
  const now = new Date();
  try { utimesSync(fileOf(id, dir), now, now); } catch { /* not in the library: nothing to keep */ }
}

/** How long a graph stays without being opened. `DETANGLED_KEEP_DAYS` sets it; 0 keeps
 *  everything. */
export function keepDays(): number {
  const set = process.env.DETANGLED_KEEP_DAYS;
  const n = set === undefined || set.trim() === '' ? 90 : Number(set);
  if (!Number.isFinite(n) || n < 0) throw new Error(`bad DETANGLED_KEEP_DAYS: ${set}`);
  return n;
}

/** Drops the graphs nobody has opened for `days`, and returns how many went. */
export function pruneLibrary(days = keepDays(), dir = libraryDir()): number {
  if (!days || !existsSync(dir)) return 0;
  const before = Date.now() - days * 86_400_000;
  let gone = 0;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json') || !safeId(name.slice(0, -5))) continue;
    try {
      const file = join(dir, name);
      if (statSync(file).mtimeMs >= before) continue;
      rmSync(file);
      gone++;
    } catch { /* gone already, or not ours to remove */ }
  }
  return gone;
}

// `detangled app` puts the showcase on the map whether or not it was ever opened, so
// taking one of those off has to be remembered. Not a .json file: it is not a graph.
const hiddenFile = (dir: string) => join(dir, 'hidden-showcase');

export function hiddenShowcase(dir = libraryDir()): Set<string> {
  try { return new Set(readFileSync(hiddenFile(dir), 'utf8').split('\n').filter(Boolean)); } catch { return new Set(); }
}

export function hideShowcase(id: string, hide: boolean, dir = libraryDir()): void {
  const ids = hiddenShowcase(dir);
  if (ids.has(id) === hide) return;
  if (hide) ids.add(id); else ids.delete(id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(hiddenFile(dir), [...ids].map((i) => `${i}\n`).join(''));
}
