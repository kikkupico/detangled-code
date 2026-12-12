// Pull requests from GitHub, through the user's own `gh` CLI.
//
// `gh` lists pull requests and answers the two questions git can't: where a PR's base
// was when it merged, and the merge-base GitHub diffs it against. The code itself comes
// from a plain `git fetch` of exactly two commits into a cache, which the analyzer then
// reads like any local repository. Nothing here holds a token; `gh` does, and git
// borrows it as a credential helper for private repositories.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Repo, type Range } from './git.js';
import { analyzeRange } from './analyze.js';
import { renderDetangled } from './detangled.js';
import { SHOWCASE } from './showcase.js';
import type { LocalGraph } from './serve.js';

export interface PrRef { repo: string; number: number }

/** A pull request with its range fixed: `base` is the merge-base GitHub diffs against. */
export interface PrPin extends PrRef { title: string; url: string; base: string; head: string }

export interface PrSummary extends PrRef {
  title: string;
  url: string;
  author: string;
  state: string;
  isDraft: boolean;
  updatedAt: string;
}

export type PrList = 'mine' | 'review';
export const PR_LISTS: readonly PrList[] = ['mine', 'review'];

const REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/;
const SHA_RE = /^[0-9a-f]{40}$/;

/** `owner/name` as GitHub spells it. Rejects `.` and `..`: the name becomes a cache path. */
export function validRepo(repo: unknown): repo is string {
  return typeof repo === 'string' && REPO_RE.test(repo) && !repo.split('/').some((s) => s === '.' || s === '..');
}

export function validNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 1e9;
}

function sha(value: unknown, what: string): string {
  if (typeof value !== 'string' || !SHA_RE.test(value)) throw new Error(`GitHub returned no usable ${what}`);
  return value;
}

/** `owner/name#123`, `owner/name/pull/123`, or the URL of any page of a github.com pull
 *  request (its files, one commit, a comment). The viewer reads its search box by the same
 *  rule: app/src/api.ts. */
export function parsePrRef(text: string): PrRef | null {
  const t = text.trim().replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '');
  const m = /^([^/\s#]+\/[^/\s#]+)(?:#(\d+)|\/pulls?\/(\d+)(?:[/?#].*)?)$/.exec(t);
  if (!m) return null;
  const ref = { repo: m[1], number: Number(m[2] ?? m[3]) };
  return validRepo(ref.repo) && validNumber(ref.number) ? ref : null;
}

export class GhError extends Error {
  constructor(message: string, readonly code: 'missing' | 'logged-out' | 'failed') { super(message); }
}

function run(cmd: string, args: string[], opts: { cwd?: string } = {}): Promise<string> {
  return new Promise((done, fail) => {
    execFile(cmd, args, {
      cwd: opts.cwd,
      maxBuffer: 64 * 1024 * 1024,
      // Never stop to ask for a password: there is no terminal behind the browser.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', NO_COLOR: '1' },
    }, (err, stdout, stderr) => {
      if (!err) { done(stdout); return; }
      const e = err as NodeJS.ErrnoException;
      if (e.code === 'ENOENT') { fail(new GhError(`${cmd} is not installed`, 'missing')); return; }
      const msg = String(stderr || err.message).trim().split('\n').filter(Boolean).pop() ?? `${cmd} failed`;
      fail(new GhError(msg, /auth login|not logged in|bad credentials/i.test(String(stderr)) ? 'logged-out' : 'failed'));
    });
  });
}

const gh = (args: string[]) => run('gh', args);

export async function ghStatus(): Promise<{ state: 'ok' | 'missing' | 'logged-out' | 'failed'; login?: string; error?: string }> {
  try {
    const login = (await gh(['api', 'user', '--jq', '.login'])).trim();
    return { state: 'ok', login };
  } catch (e) {
    // Being offline is not being logged out, and logging in again would not help.
    if (e instanceof GhError && e.code !== 'failed') return { state: e.code };
    return { state: 'failed', error: e instanceof Error ? e.message : String(e) };
  }
}

const SEARCH: Record<PrList, string[]> = {
  mine: ['--author=@me', '--state=open'],
  review: ['--review-requested=@me', '--state=open'],
};

export async function listPrs(list: PrList): Promise<PrSummary[]> {
  const out = await gh(['search', 'prs', ...SEARCH[list], '--sort', 'updated', '--limit', '40',
    '--json', 'number,title,url,repository,author,state,isDraft,updatedAt']);
  const rows = JSON.parse(out) as {
    number: number; title: string; url: string; state: string; isDraft: boolean; updatedAt: string;
    repository: { nameWithOwner: string }; author: { login: string };
  }[];
  return rows.map((r) => ({
    repo: r.repository.nameWithOwner, number: r.number, title: r.title, url: r.url,
    author: r.author?.login ?? '', state: r.state, isDraft: r.isDraft, updatedAt: r.updatedAt,
  }));
}

/** Fixes a pull request's range. A merged PR is measured against the base as it stood when
 *  it merged (the merge commit's first parent), not today's tip: once a PR is merged with a
 *  merge commit its head is an ancestor of the base branch, and against the tip it would
 *  have no changes at all. */
export async function resolvePr(ref: PrRef): Promise<PrPin> {
  const view = JSON.parse(await gh(['pr', 'view', String(ref.number), '-R', ref.repo,
    '--json', 'title,url,state,headRefOid,baseRefOid,mergeCommit'])) as {
    title: string; url: string; state: string; headRefOid: string; baseRefOid: string; mergeCommit: { oid: string } | null;
  };
  const head = sha(view.headRefOid, 'head commit');
  let baseTip = sha(view.baseRefOid, 'base commit');
  if (view.state === 'MERGED' && view.mergeCommit?.oid) {
    const merge = sha(view.mergeCommit.oid, 'merge commit');
    baseTip = sha((await gh(['api', `repos/${ref.repo}/commits/${merge}`, '--jq', '.parents[0].sha'])).trim(), 'merge parent');
  }
  const base = sha((await gh(['api', `repos/${ref.repo}/compare/${baseTip}...${head}`, '--jq', '.merge_base_commit.sha'])).trim(), 'merge-base');
  return { ...ref, title: view.title, url: view.url, base, head };
}

/** A pull request's range, from the showcase when it is one of those: they are already
 *  pinned, so they open without `gh`. */
export async function pinPr(ref: PrRef): Promise<PrPin> {
  const same = (p: PrRef) => p.number === ref.number && p.repo.toLowerCase() === ref.repo.toLowerCase();
  return SHOWCASE.find(same) ?? await resolvePr(ref);
}

export const prTitle = (pin: PrPin): string => `${pin.title} (${pin.repo}#${pin.number})`;

export const prRange = (pin: PrPin): Range => ({ base: pin.base, head: pin.head, label: `${pin.repo}#${pin.number}` });

export function cacheDir(): string {
  return process.env.DETANGLED_CACHE ?? join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'detangled');
}

export const VERSION: string = (() => {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    return (JSON.parse(readFileSync(join(here, '../../package.json'), 'utf8')) as { version: string }).version;
  } catch { return 'dev'; }
})();

/** Same PR, same id: opening it again after new commits replaces the place on the map. */
export function prGraphId(ref: PrRef): string {
  return `pr-${ref.repo.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${ref.number}`;
}

// One fetch per repository at a time: two into the same .git would fight over its locks.
const queues = new Map<string, Promise<unknown>>();
function serially<T>(key: string, job: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(job);
  queues.set(key, next);
  return next;
}

function checkPin(pin: PrPin): void {
  if (!validRepo(pin.repo) || !validNumber(pin.number)) throw new Error('bad pull request');
  sha(pin.base, 'base'); sha(pin.head, 'head');
}

async function fetchInto(pin: PrPin, root: string): Promise<Repo> {
  const dir = join(root, 'repos', pin.repo);
  if (!existsSync(join(dir, '.git'))) {
    mkdirSync(dir, { recursive: true });
    await run('git', ['init', '-q'], { cwd: dir });
  }
  const have = async (rev: string) => run('git', ['cat-file', '-e', `${rev}^{commit}`], { cwd: dir }).then(() => true, () => false);
  if (!(await have(pin.base)) || !(await have(pin.head))) {
    await run('git', ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential',
      'fetch', '-q', '--depth=1', '--no-tags', `https://github.com/${pin.repo}.git`, pin.base, pin.head], { cwd: dir });
  }
  return Repo.open(dir);
}

/** A repository in the cache holding the pull request's two commits. */
export async function fetchPr(pin: PrPin, root = cacheDir()): Promise<Repo> {
  checkPin(pin);
  return serially(pin.repo, () => fetchInto(pin, root));
}

/** The pinned range as a Detangled graph, from the disk cache when this analyzer version
 *  has already read it. */
export async function prGraph(pin: PrPin, root = cacheDir()): Promise<LocalGraph> {
  checkPin(pin);
  const id = prGraphId(pin);
  const title = prTitle(pin);
  const cached = join(root, 'graphs', pin.repo, `${pin.number}-${pin.base.slice(0, 12)}-${pin.head.slice(0, 12)}-${VERSION}.yaml`);
  if (existsSync(cached)) return { id, title, yaml: readFileSync(cached, 'utf8') };

  return serially(pin.repo, async () => {
    const repo = await fetchInto(pin, root);
    const range = prRange(pin);
    const yaml = renderDetangled(analyzeRange(repo, range), range, title, { repo: pin.repo, number: pin.number });
    mkdirSync(dirname(cached), { recursive: true });
    writeFileSync(cached + '.tmp', yaml);
    renameSync(cached + '.tmp', cached);
    return { id, title, yaml };
  });
}
