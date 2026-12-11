// The viewer's library: every graph opened through the CLI, kept on disk so the browser
// keeps nothing. Pull requests opened from the viewer and ranges opened with `--open`
// are saved here, and the viewer reads the whole library from the server on each load,
// so `detangled app` shows everything opened before, in any browser and on any port.
//
// One JSON file per graph, named by its id. Ids are the CLI's own (`pr-…`,
// `detangled-<hash>`), made of letters, digits and dashes, so they are safe as file names.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { LocalGraph } from './serve.js';

interface Saved extends LocalGraph { savedAt: number }

/** Where the library lives: user data, not cache, since clearing it loses the list. */
export function libraryDir(): string {
  return process.env.DETANGLED_LIBRARY
    ?? join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'detangled', 'library');
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,200}$/;

export function saveGraph(g: LocalGraph, dir = libraryDir()): void {
  if (!SAFE_ID.test(g.id)) throw new Error(`bad graph id: ${g.id}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${g.id}.json`);
  // Written aside and renamed, so a reader never sees half a file.
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ id: g.id, title: g.title, yaml: g.yaml, savedAt: Date.now() } satisfies Saved));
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
