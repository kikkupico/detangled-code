#!/usr/bin/env node
// Measures detangled on the pull requests it finds hardest (scripts/stress-prs.json; see
// STRESS.md): analyses each with this build and prints what it made of it and how long it
// took, so the numbers can be compared as the analyser and the viewer change.
//
//   npm run stress                 (from packages/detangled; builds first)
//   npm run stress -- trpc         (only the pull requests whose repo or note match)
//
// Repositories are fetched into the usual cache (two commits each, shallow) and kept, so a
// rerun only analyses; graphs are always rebuilt, never read from the cache.
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheDir } from '../dist/src/cache.js';
import { prGraph } from '../dist/src/github.js';

const here = dirname(fileURLToPath(import.meta.url));
const filter = process.argv[2]?.toLowerCase();
const prs = JSON.parse(readFileSync(join(here, 'stress-prs.json'), 'utf8'))
  .filter((p) => !filter || `${p.repo} ${p.stresses} ${p.note}`.toLowerCase().includes(filter));
const root = join(cacheDir(), 'stress');

const rows = [];
for (const pr of prs) {
  rmSync(join(root, 'graphs'), { recursive: true, force: true });
  const t = performance.now();
  const g = await prGraph(pr, root);
  const ms = performance.now() - t;
  const files = [...g.yaml.matchAll(/^ {6}- \{ path: .*\bdecls: (\d+)/gm)];
  rows.push({
    pr: `${pr.repo}#${pr.number}`,
    stresses: pr.stresses,
    files: files.length,
    changes: files.reduce((n, m) => n + Number(m[1]), 0),
    dependencies: Number(/^ {4}dependencies: (\d+)$/m.exec(g.yaml)?.[1] ?? 0),
    cycles: new Set([...g.yaml.matchAll(/In dependency cycle (\d+)\./g)].map((m) => m[1])).size,
    'graph KB': Math.round(Buffer.byteLength(g.yaml) / 1024),
    'seconds': Number((ms / 1000).toFixed(1)),
  });
  process.stderr.write(`stress: ${pr.repo}#${pr.number} ${(ms / 1000).toFixed(1)}s\n`);
}
console.table(rows);
