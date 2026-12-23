import { basename, extname } from 'node:path';
import { diff, type Range, type Repo } from './git.js';
import { analyzeDiff, type Analysis, type AnalyzeOptions, type Side } from './graph.js';
import { languageOf, prepareLanguages } from './languages/index.js';
import { Resolver } from './resolve.js';
import type { FileInfo } from './symbols.js';

/** Analyses one range of a repository: the diff, with both sides readable for resolving. */
export async function analyzeRange(repo: Repo, range: Range, options: AnalyzeOptions = {}): Promise<Analysis> {
  const files = diff(repo, range);
  const unread = await prepareLanguages(files.flatMap((f) => (f.binary ? [] : [f.oldPath, f.newPath])).filter((p): p is string => !!p));
  // Resolving a name reads on through code of one kind; anything else is read for itself.
  repo.kindOf = (p) => (languageOf(p) ? extname(p) : basename(p));
  const parsed = new Map<string, FileInfo | null>();
  const side = (rev: string | null): Side => {
    const read = (p: string) => repo.read(rev, p);
    // By path as well as content: how a file is parsed depends on its extension. A file in
    // the working tree has no blob, so there nothing is shared.
    const key = (p: string) => {
      const id = rev === null ? null : repo.blobId(rev, p);
      return id && `${id}:${p}`;
    };
    return { read, resolver: new Resolver(repo.listFiles(rev), read, { key, parsed }) };
  };
  const analysis = analyzeDiff(files, side(range.base), side(range.head), options);
  return unread.length ? { ...analysis, unread } : analysis;
}

/** The head commit's subject when the range is one commit, else the range itself. */
export function titleOf(repo: Repo, range: Range): string {
  if (range.head === null) return `Uncommitted changes vs ${range.label}`;
  const count = Number(repo.tryRun(['rev-list', '--count', `${range.base}..${range.head}`])?.trim() ?? 0);
  if (count === 1) return repo.tryRun(['log', '-1', '--format=%s', range.head])?.trim() || range.label;
  return `${range.label} (${count} commits)`;
}
