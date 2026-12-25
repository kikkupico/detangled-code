import { basename, extname } from 'node:path';
import { diff, type Range, type Repo } from './git.js';
import { analyzeDiff, type Analysis, type AnalyzeOptions, type Side } from './graph.js';
import { languageOf, prepareLanguages } from './languages/index.js';
import { codeFiles, findRings } from './rings.js';
import { Resolver } from './resolve.js';
import type { FindFiles, WordSet } from './outside.js';
import type { FileInfo } from './symbols.js';

/** To find what uses a change from outside it: the most files parsed and read, and the largest. */
const MAX_FILES = 1000;
const MAX_READ = 6000;
const MAX_SIZE = 400_000;
const NOT_OURS = /(?:^|\/)(?:node_modules|vendor|third_party|dist)\//;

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
  // Only files that could name what changed: those of the languages the diff is in.
  const langs = new Set(files.flatMap((f) => (f.binary ? [] : [languageOf(f.path)])).filter((l) => l && l.name !== 'sql'));
  const exts = langs.size ? [...new Set(repo.listFiles(range.head).filter((p) => langs.has(languageOf(p))).map((p) => extname(p)))] : [];
  const findFiles: FindFiles = (sets, limit = MAX_FILES) => {
    // By the first word, which is the rarer: a type is named in fewer files than `get` is.
    const naming = (words: Iterable<string>) => repo.filesWith(range.head, [...new Set(words)].sort(), exts).filter((p) => !NOT_OURS.test(p) && languageOf(p));
    let paths = naming(sets.map((s) => s.words[0]));
    const texts = new Map<string, string>();
    const text = (p: string) => texts.get(p) ?? (texts.set(p, repo.read(range.head, p) ?? ''), texts.get(p)!);
    let capped = paths.length > MAX_READ;
    paths = paths.slice(0, MAX_READ);
    let all = sets;
    if ([...langs].some((l) => l!.nests)) {
      // A member is also used on the types that inherit it, in files that name only those.
      let members = sets.filter((s) => s.words.length > 1);
      const known = new Set(members.map((s) => s.words[0]));
      for (let round = 0; round < 3 && members.length; round++) {
        const heirs: WordSet[] = [];
        for (const p of paths) {
          for (const [, name, parents] of text(p).matchAll(/\b(?:class|interface|enum|record)\s+(\w+)([^{;]*\b(?:extends|implements)\b[^{;]*)\{/g)) {
            if (known.has(name)) continue;
            const words = new Set(parents.match(/\w+/g));
            for (const { words: [type, member] } of members) if (words.has(type)) heirs.push({ words: [name, member] });
          }
        }
        for (const h of heirs) known.add(h.words[0]);
        if (known.size > 200) { capped = true; break; }
        members = heirs;
        if (!heirs.length) break;
        all = [...all, ...heirs];
        paths = [...new Set([...paths, ...naming(heirs.map((s) => s.words[0]))])];
        if (paths.length > MAX_READ) { capped = true; paths = paths.slice(0, MAX_READ); }
      }
    }
    // Then by the rest of a set, before anything is parsed.
    const hits = paths.filter((p) => {
      const t = text(p);
      if (t.length > MAX_SIZE) return false;
      const words = new Set(t.match(/#?[\w$'-]+|\w+/g));
      const has = (w: string) => words.has(w) || new RegExp(`(?<!\\w)${w.replace(/[$]/g, '\\$&')}(?!\\w)`).test(t);
      const reaches = (scope: string | undefined) => !scope || languageOf(p)!.scope?.(p) === scope || t.includes(`${scope.split('/').at(-1)}"`);
      return all.some((s) => reaches(s.scope) && s.words.every(has));
    });
    return { paths: hits.slice(0, limit), capped: capped || hits.length > limit };
  };
  const head = side(range.head);
  const analysis = analyzeDiff(files, side(range.base), head, { ...(repo.partial() || !exts.length ? {} : { findFiles }), ...options });
  if (analysis.outside) analysis.rings = findRings(analysis, head, findFiles, codeFiles(repo.listFiles(range.head).filter((p) => !NOT_OURS.test(p))).length);
  return unread.length ? { ...analysis, unread } : analysis;
}

/** The head commit's subject when the range is one commit, else the range itself. */
export function titleOf(repo: Repo, range: Range): string {
  if (range.head === null) return `Uncommitted changes vs ${range.label}`;
  const count = Number(repo.tryRun(['rev-list', '--count', `${range.base}..${range.head}`])?.trim() ?? 0);
  if (count === 1) return repo.tryRun(['log', '-1', '--format=%s', range.head])?.trim() || range.label;
  return `${range.label} (${count} commits)`;
}
