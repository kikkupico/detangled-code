// How far a change reaches: the unchanged code that uses it, then the code that uses that,
// and so on outwards. Each ring is found as the first is (outside.ts), by taking the
// declarations of the ring before it as if they were what changed. Only real uses are
// followed: naming a type passes nothing on. Tests are left out.
import type { FileDiff } from './git.js';
import { posix } from 'node:path';
import { analyzeDiff, TEST_DIR, type Analysis, type Side } from './graph.js';
import { languageOf } from './languages/index.js';
import type { FindFiles } from './outside.js';

export interface RingPlace {
  /** 1 for code that uses the change itself. */
  ring: number;
  path: string;
  line: number;
  /** The declaration; none for code at the top of a file, which nothing can use in turn. */
  within?: string;
  code: string;
  /** What it uses: ids of changed declarations in the first ring, then `placeId`s of the
   *  ring before. */
  uses: Set<string>;
}

export interface Rings {
  places: Map<string, RingPlace>;
  /** Code files in the whole repository, tests left out, as they are from the rings: what the
   *  reached files are a share of. */
  files: number;
  /** Some files, or some of a ring, were left out. */
  capped: boolean;
}

const RINGS = 3;
/** The most places a ring is followed on from. */
const MAX_RING = 300;
/** The most files read for one ring past the first. */
const MAX_FILES = 400;

const isTest = (path: string): boolean => TEST_DIR.test(path) || !!languageOf(path)?.testFile.test(path);

/** The files the rings are a share of, out of all of a repository's. */
export const codeFiles = (paths: string[]): string[] => paths.filter((p) => {
  const lang = languageOf(p);
  return lang && lang.name !== 'sql' && !isTest(p);
});

export const placeId = (p: { path: string; within?: string }): string => `${p.path}#${p.within ?? ''}`;

/** The same search cut to MAX_FILES, keeping those most likely to matter: beside what is
 *  used first, then by how much of the path they share. Tests are not followed, so not read. */
function near(findFiles: FindFiles, used: string[]): FindFiles {
  const dirs = new Set(used.flatMap((p) => {
    const parts = posix.dirname(p).split('/');
    return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
  }));
  const shared = (path: string) => {
    const parts = posix.dirname(path).split('/');
    let n = parts.length;
    while (n && !dirs.has(parts.slice(0, n).join('/'))) n--;
    return n;
  };
  return (sets) => {
    const { paths, capped } = findFiles(sets, Infinity);
    const code = paths.filter((p) => !isTest(p));
    const order = new Map(code.map((p) => [p, shared(p)]));
    return { paths: code.sort((a, b) => order.get(b)! - order.get(a)! || (a < b ? -1 : 1)).slice(0, MAX_FILES), capped: capped || code.length > MAX_FILES };
  };
}

export function findRings(a: Analysis, head: Side, findFiles: FindFiles, files: number): Rings {
  const places = new Map<string, RingPlace>();
  if (!a.outside) return { places, files, capped: false };
  const changed = new Set(a.nodes.map((n) => n.id));
  let capped = a.outside.capped;
  let uses = a.outside.uses;
  for (let ring = 1; ring <= RINGS; ring++) {
    const found = new Map<string, RingPlace>();
    for (const [used, list] of uses) {
      for (const u of list) {
        if (u.as !== 'use') continue;
        const id = placeId(u);
        if (changed.has(id) || places.has(id)) continue;
        const known = found.get(id);
        if (known) known.uses.add(used);
        else found.set(id, { ring, path: u.path, line: u.line, within: u.within, code: u.code, uses: new Set([used]) });
      }
    }
    if (found.size > MAX_RING) capped = true;
    const kept = [...found].sort(([x], [y]) => (x < y ? -1 : 1)).slice(0, MAX_RING);
    for (const [id, p] of kept) places.set(id, p);
    if (ring === RINGS) break;

    // The line each place uses the last ring on, as a diff that touches only those.
    const byFile = new Map<string, Map<number, string>>();
    for (const [, p] of kept) {
      if (!p.within) continue;
      byFile.set(p.path, (byFile.get(p.path) ?? new Map<number, string>()).set(p.line, p.code));
    }
    if (!byFile.size) break;
    let hunk = 1;
    const diffs = [...byFile].map(([path, lines]): FileDiff => ({
      oldPath: path, newPath: path, path, status: 'modified', binary: false,
      hunks: [...lines].sort((x, y) => x[0] - y[0]).map(([line, code]) => ({
        id: hunk++, file: path, oldStart: line, oldCount: 0, newStart: line, newCount: 1, header: '', lines: [`+${code}`],
      })),
    }));
    const next = analyzeDiff(diffs, head, head, { context: 0, findFiles: near(findFiles, [...byFile.keys()]) }).outside!;
    capped ||= next.capped;
    uses = next.uses;
  }
  return { places, files, capped };
}
