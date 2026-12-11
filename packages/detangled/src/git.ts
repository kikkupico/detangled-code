import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export class Repo {
  private constructor(readonly root: string) {}

  static open(cwd: string): Repo {
    return new Repo(git(cwd, ['rev-parse', '--show-toplevel']).trim());
  }

  run(args: string[]): string {
    return git(this.root, args);
  }

  tryRun(args: string[]): string | null {
    try {
      return this.run(args);
    } catch {
      return null;
    }
  }

  revParse(rev: string): string | null {
    return this.tryRun(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])?.trim() || null;
  }

  /** File contents at a revision, or from the working tree when rev is null. */
  read(rev: string | null, path: string): string | null {
    if (rev === null) {
      try {
        return readFileSync(join(this.root, path), 'utf8');
      } catch {
        return null;
      }
    }
    return this.tryRun(['show', `${rev}:${path}`]);
  }

  /** All tracked paths at a revision; for the working tree, tracked plus untracked-but-not-ignored. */
  listFiles(rev: string | null): string[] {
    const out = rev === null
      ? this.run(['ls-files', '-co', '--exclude-standard'])
      : this.run(['ls-tree', '-r', '--name-only', rev]);
    return out.split('\n').filter(Boolean);
  }
}

export interface Range {
  base: string;
  /** null means the working tree */
  head: string | null;
  label: string;
}

const DEFAULT_BRANCHES = ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master'];

export function resolveRange(repo: Repo, spec: string | undefined, worktree: boolean): Range {
  const need = (rev: string): string => {
    const sha = repo.revParse(rev);
    if (!sha) throw new Error(`unknown revision: ${rev}`);
    return sha;
  };
  if (spec) {
    const three = spec.split('...');
    if (three.length === 2) {
      const a = need(three[0] || 'HEAD');
      const b = need(three[1] || 'HEAD');
      const mb = repo.run(['merge-base', a, b]).trim();
      return { base: mb, head: worktree ? null : b, label: spec };
    }
    const two = spec.split('..');
    if (two.length === 2) {
      return { base: need(two[0] || 'HEAD'), head: worktree ? null : need(two[1] || 'HEAD'), label: spec };
    }
    return { base: need(spec), head: worktree ? null : need('HEAD'), label: worktree ? `${spec}..(working tree)` : `${spec}..HEAD` };
  }
  if (worktree) return { base: need('HEAD'), head: null, label: 'HEAD..(working tree)' };
  const head = need('HEAD');
  for (const b of DEFAULT_BRANCHES) {
    const sha = repo.revParse(b);
    if (!sha) continue;
    const mb = repo.tryRun(['merge-base', head, sha])?.trim();
    if (mb && mb !== head) return { base: mb, head, label: `${b.replace(/^origin\/HEAD$/, 'origin')}...HEAD` };
  }
  throw new Error('could not find a base branch that HEAD diverges from; pass one, e.g. `detangled HEAD~1` or `detangled main..feature`, or use --worktree');
}

export interface Hunk {
  id: number;
  file: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  header: string;
  lines: string[];
}

export interface FileDiff {
  oldPath: string | null;
  newPath: string | null;
  /** newPath ?? oldPath: the key used everywhere else */
  path: string;
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  binary: boolean;
  hunks: Hunk[];
}

export function diff(repo: Repo, range: Range): FileDiff[] {
  const args = ['diff', '-U0', '-M', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', range.base];
  if (range.head) args.push(range.head);
  return parseDiff(repo.run(args));
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

export function parseDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  type Pending = Omit<FileDiff, 'path' | 'status'> & { added?: boolean; deleted?: boolean; renamed?: boolean };
  let cur: Pending | null = null;
  let hunk: Hunk | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  let hunkId = 0;
  const done: Pending[] = [];

  const strip = (p: string, prefix: string): string | null => {
    p = p.replace(/\t$/, '');
    if (p === '/dev/null') return null;
    return p.startsWith(prefix) ? p.slice(prefix.length) : p;
  };

  for (const line of text.split('\n')) {
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      if (line.startsWith('-')) oldLeft--;
      else if (line.startsWith('+')) newLeft--;
      else if (!line.startsWith('\\')) continue;
      hunk.lines.push(line);
      continue;
    }
    if (line.startsWith('\\') && hunk) {
      hunk.lines.push(line);
      continue;
    }
    if (line.startsWith('diff --git ')) {
      hunk = null;
      const m = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
      cur = { oldPath: m?.[1] ?? null, newPath: m?.[2] ?? null, binary: false, hunks: [] };
      done.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('new file mode')) cur.added = true;
    else if (line.startsWith('deleted file mode')) cur.deleted = true;
    else if (line.startsWith('rename from ')) { cur.oldPath = line.slice(12); cur.renamed = true; }
    else if (line.startsWith('rename to ')) { cur.newPath = line.slice(10); cur.renamed = true; }
    else if (line.startsWith('Binary files ')) cur.binary = true;
    else if (line.startsWith('--- ')) cur.oldPath = strip(line.slice(4), 'a/');
    else if (line.startsWith('+++ ')) cur.newPath = strip(line.slice(4), 'b/');
    else {
      const m = HUNK_RE.exec(line);
      if (!m) continue;
      const oldCount = m[2] === undefined ? 1 : Number(m[2]);
      const newCount = m[4] === undefined ? 1 : Number(m[4]);
      hunk = {
        id: hunkId++,
        file: '',
        oldStart: Number(m[1]),
        oldCount,
        newStart: Number(m[3]),
        newCount,
        header: line,
        lines: [],
      };
      oldLeft = oldCount;
      newLeft = newCount;
      cur.hunks.push(hunk);
    }
  }

  for (const f of done) {
    if (f.added) f.oldPath = null;
    if (f.deleted) f.newPath = null;
    const path = (f.newPath ?? f.oldPath)!;
    const status = f.added ? 'added' : f.deleted ? 'deleted' : f.renamed ? 'renamed' : 'modified';
    for (const h of f.hunks) h.file = path;
    files.push({ oldPath: f.oldPath, newPath: f.newPath, path, status, binary: f.binary, hunks: f.hunks });
  }
  return files;
}
