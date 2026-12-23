import { execFileSync } from 'node:child_process';
import { accessSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join, resolve } from 'node:path';

function git(cwd: string, args: string[], opts: { env?: Record<string, string>; input?: string } = {}): string {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
    stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    input: opts.input,
    env: opts.env && { ...process.env, ...opts.env },
  });
}

/** How many files one read may bring in with it, at most. */
const MAX_READ_AHEAD = 512;

export class Repo {
  private constructor(readonly root: string) {}

  /** rev -> path -> blob id, for every file of a revision (a submodule has no blob: null). */
  private trees = new Map<string, Map<string, string | null>>();
  /** Which files are read together: those this gives one answer for. Files of one name
   *  (every package.json) unless the analysis knows better. */
  kindOf: (path: string) => string = basename;
  /** `rev:kind` -> the files of that kind, in tree order, and where each one is in it. */
  private kinds = new Map<string, { paths: string[]; at: Map<string, number> }>();
  private blobs = new Map<string, Buffer | null>();
  private readAhead = 1;
  /** The most one read may bring in, in bytes. */
  maxBatch = 512 * 1024 * 1024;

  static open(cwd: string): Repo {
    // Checked first: a missing directory and a missing git both fail to start with ENOENT.
    if (!existsSync(cwd)) throw new Error(`no such directory: ${cwd}`);
    let root: string;
    try {
      root = git(cwd, ['rev-parse', '--show-toplevel']).trim();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('git is not installed, or not on your PATH');
      // git's own words for anything else: a repository it finds unsafe, say.
      const said = String((e as { stderr?: string }).stderr ?? '').trim().split('\n')[0].replace(/^fatal: /, '');
      throw new Error(!said || /^not a git repository/.test(said) ? `not a git repository: ${cwd}` : said);
    }
    if (!root) throw new Error(`no working tree here: ${cwd}`);
    return new Repo(root);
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
    const id = this.blobId(rev, path);
    if (!id) return null;
    if (!this.blobs.has(id)) this.load(rev, path, id);
    return this.blobs.get(id)?.toString('utf8') ?? null;
  }

  /** What a file's content is stored as: two revisions with one id for it hold the same file. */
  blobId(rev: string, path: string): string | null {
    return this.tree(rev).get(path) ?? null;
  }

  private tree(rev: string): Map<string, string | null> {
    let t = this.trees.get(rev);
    if (!t) {
      t = new Map();
      // -z: paths as they are, never quoted.
      for (const entry of this.run(['ls-tree', '-z', '-r', rev]).split('\0')) {
        const m = /^\d+ (\w+) ([0-9a-f]+)\t(.*)$/s.exec(entry);
        if (m) t.set(m[3], m[1] === 'blob' ? m[2] : null);
      }
      this.trees.set(rev, t);
    }
    return t;
  }

  /**
   * Reads a blob, and with it the files of its kind that follow it in the tree. Starting git is
   * what a read costs, and resolving names through a package that re-exports everything
   * asks for its files one after another, in about this order; so each read that finds
   * nothing ready brings in twice as many as the last. A small change stays a few reads.
   */
  private load(rev: string, path: string, id: string): void {
    const want = new Set([id]);
    if (this.readAhead > 1) {
      const kindOf = this.kindOf(path);
      const kind = `${rev}:${kindOf}`;
      let r = this.kinds.get(kind);
      if (!r) {
        const paths = [...this.tree(rev)].filter(([p, b]) => b && this.kindOf(p) === kindOf).map(([p]) => p);
        this.kinds.set(kind, r = { paths, at: new Map(paths.map((p, i) => [p, i])) });
      }
      for (let i = r.at.get(path) ?? r.paths.length; i < r.paths.length && want.size < this.readAhead; i++) {
        const next = this.blobId(rev, r.paths[i])!;
        if (!this.blobs.has(next)) want.add(next);
      }
    }
    if (this.readAhead < MAX_READ_AHEAD && !this.partial()) this.readAhead *= 2;
    // What was read ahead may be too much to hold at once (a folder of huge generated
    // files); the file asked for is then read alone, and only its own failure counts.
    if (!this.batch([...want]) && want.size > 1) this.batch([id]);
    if (!this.blobs.has(id)) this.blobs.set(id, null);
  }

  /** Reads blobs into `blobs`; false when git could not be read to the end. */
  private batch(ids: string[]): boolean {
    let out: Buffer;
    try {
      out = execFileSync('git', ['cat-file', '--batch'], {
        cwd: this.root, input: ids.join('\n') + '\n', maxBuffer: this.maxBatch, stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch {
      return false;
    }
    // Each answer is `<id> blob <size>`, the content and a newline; or `<id> missing`.
    for (let at = 0; at < out.length;) {
      const eol = out.indexOf(10, at);
      const [got, type, size] = out.toString('latin1', at, eol).split(' ');
      at = eol + 1;
      if (type !== 'blob') { this.blobs.set(got, null); continue; }
      this.blobs.set(got, out.subarray(at, at + Number(size)));
      at += Number(size) + 1;
    }
    return true;
  }

  /** The files at a revision that hold any of these words, of the types given (`.ts`). Not
   *  for a partial clone, where looking would fetch every file there is. */
  filesWith(rev: string | null, words: string[], exts: string[]): string[] {
    const out = this.tryRun(['grep', '-l', '-z', '-I', '-w', '-F', '--no-color', '--full-name', ...(rev === null ? ['--untracked'] : []),
      ...words.flatMap((w) => ['-e', w]), ...(rev === null ? [] : [rev]), '--', ...exts.map((e) => `:(top,glob)**/*${e}`)]);
    // Finding nothing is a failure to git.
    return (out ?? '').split('\0').filter(Boolean).map((p) => (rev === null ? p : p.slice(rev.length + 1)));
  }

  private isPartial?: boolean;
  /** A partial clone fetches a blob it lacks over the network when it is read, one by one:
   *  there, only what is asked for is read. */
  partial(): boolean {
    return this.isPartial ??= this.tryRun(['config', '--get-regexp', '^(extensions\\.partialclone|remote\\..*\\.promisor)$']) !== null;
  }

  /** All tracked paths at a revision; for the working tree, tracked plus untracked-but-not-ignored. */
  listFiles(rev: string | null): string[] {
    if (rev !== null) return [...this.tree(rev).keys()];
    return this.run(['ls-files', '-z', '-co', '--exclude-standard']).split('\0').filter(Boolean);
  }

  /** Files git neither tracks nor ignores, which its own diff leaves out. A repository
   *  inside this one is listed as a directory, and is not a file of this one. */
  untracked(): string[] {
    return this.run(['ls-files', '-z', '-o', '--exclude-standard']).split('\0').filter((p) => {
      if (!p || p.endsWith('/')) return false;
      try {
        const at = join(this.root, p);
        if (!lstatSync(at).isSymbolicLink()) accessSync(at, constants.R_OK);
        return true;
      } catch {
        return false; // gone since, or not ours to read: git would stop at it
      }
    });
  }

  /**
   * Runs git as if `paths` had been added with `git add -N`, so a diff shows them whole,
   * and an untracked file that a tracked one was moved to shows as the rename it is. The
   * user's index and objects are left alone: both are written to a directory of their own.
   */
  runAdding(paths: string[], args: string[]): string {
    const at = (name: string) => resolve(this.root, this.run(['rev-parse', '--git-path', name]).replace(/\n$/, ''));
    const dir = mkdtempSync(join(tmpdir(), 'detangled-index-'));
    try {
      const real = at('index');
      const index = join(dir, 'index');
      if (existsSync(real)) {
        copyFileSync(real, index);
        // git takes a file changed since its index was written to need reading again. A copy
        // is newer, and would hide an edit made in the same moment as the last `git add`.
        const then = new Date(statSync(real).mtimeMs - 1000);
        utimesSync(index, then, then);
      }
      const objects = join(dir, 'objects');
      mkdirSync(objects);
      const others = [at('objects'), process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean).join(delimiter);
      git(this.root, ['-c', 'core.splitIndex=false', 'add', '-N', '--pathspec-from-file=-', '--pathspec-file-nul'], {
        input: paths.join('\0'),
        env: { GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: others, GIT_LITERAL_PATHSPECS: '1' },
      });
      return git(this.root, args, { env: { GIT_INDEX_FILE: index } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

export interface Range {
  base: string;
  /** null means the working tree */
  head: string | null;
  label: string;
  /** Untracked files to count as added, for a range that ends at the working tree. */
  untracked?: string[];
}

const DEFAULT_BRANCHES = ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master'];

export function resolveRange(repo: Repo, spec: string | undefined, worktree: boolean): Range {
  const need = (rev: string): string => {
    const sha = repo.revParse(rev);
    if (!sha) throw new Error(rev === 'HEAD' ? 'this repository has no commits yet' : `unknown revision: ${rev}`);
    return sha;
  };
  if (spec) {
    const end = /\.\.\.?(.+)$/.exec(spec)?.[1];
    if (worktree && end) throw new Error(`--worktree compares with the working tree, so the range can't also end at ${end}; pass only its base`);
    const three = spec.split('...');
    if (three.length === 2) {
      const a = need(three[0] || 'HEAD');
      const b = need(three[1] || 'HEAD');
      const mb = repo.tryRun(['merge-base', a, b])?.trim();
      if (!mb) throw new Error(`no common commit between ${three[0] || 'HEAD'} and ${three[1] || 'HEAD'}; in a shallow clone, fetch more history (git fetch --unshallow)`);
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

// Every option a user's git config could change the output with is given here, so a range
// reads the same for everyone: where hunks fall decides which declaration owns a line, and
// the order of files breaks ties. The parser needs hunks with no context, and lines that
// are the file's own.
const DIFF_ARGS = ['diff', '-U0', '--inter-hunk-context=0', '--diff-algorithm=myers', '--indent-heuristic', '-O/dev/null', '-M', '--no-color', '--no-ext-diff', '--no-textconv',
  '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/'];

export function diff(repo: Repo, range: Range): FileDiff[] {
  const args = [...DIFF_ARGS, range.base];
  if (range.head) args.push(range.head);
  return parseDiff(range.untracked?.length ? repo.runAdding(range.untracked, args) : repo.run(args));
}

const ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };

/** A path as git prints it: one with a quote, a backslash or a control character is
 *  C-quoted, its bytes escaped, whatever core.quotePath says. */
export function unquotePath(p: string): string {
  if (p.length < 2 || !p.startsWith('"') || !p.endsWith('"')) return p;
  const parts: Buffer[] = [];
  for (const m of p.slice(1, -1).matchAll(/\\([0-7]{3}|.)|[^\\]+/g)) {
    const e = m[1];
    parts.push(e === undefined ? Buffer.from(m[0]) : Buffer.from(e.length === 3 ? [parseInt(e, 8)] : [ESCAPES[e] ?? e.charCodeAt(0)]));
  }
  return Buffer.concat(parts).toString('utf8');
}

/**
 * The two paths of a `diff --git` line. It is the only place a binary file, an empty one or
 * a change of mode alone is named. Unquoted paths may hold spaces, and even " b/", so the
 * line is ambiguous in general; but a file that was not renamed has the same path on both
 * sides, which puts the split in the middle. (A rename also has `rename from` and
 * `rename to` lines, which replace these.)
 */
function headerPaths(rest: string): [string | null, string | null] {
  const name = (side: string) => unquotePath(side).replace(/^[ab]\//, '');
  const mid = (rest.length - 1) / 2;
  if (Number.isInteger(mid) && rest[mid] === ' ' && name(rest.slice(0, mid)) === name(rest.slice(mid + 1))) {
    return [name(rest.slice(0, mid)), name(rest.slice(mid + 1))];
  }
  const m = /^("(?:[^"\\]|\\.)*"|a\/.*) ("(?:[^"\\]|\\.)*"|b\/.*)$/.exec(rest);
  return m ? [name(m[1]), name(m[2])] : [null, null];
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
    p = unquotePath(p.replace(/\t$/, ''));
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
      const [oldPath, newPath] = headerPaths(line.slice('diff --git '.length));
      cur = { oldPath, newPath, binary: false, hunks: [] };
      done.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('new file mode')) cur.added = true;
    else if (line.startsWith('deleted file mode')) cur.deleted = true;
    else if (line.startsWith('rename from ')) { cur.oldPath = unquotePath(line.slice(12)); cur.renamed = true; }
    else if (line.startsWith('rename to ')) { cur.newPath = unquotePath(line.slice(10)); cur.renamed = true; }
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
