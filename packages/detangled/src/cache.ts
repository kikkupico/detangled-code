// What `detangled` fetched and worked out for pull requests, all of it possible to get
// again: the commits under repos/<owner>/<name>, and the finished graphs under
// graphs/<owner>/<name>. Both are touched when used, and dropped once unused for a while.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const CACHE_DAYS = 30;
/** <number>-<base>-<head>-<version>.yaml, as prGraph names them. */
const GRAPH_FILE = /^\d+-[0-9a-f]{12}-[0-9a-f]{12}-.+\.yaml(?:\.tmp)?$/;
/** Where a repository goes to be deleted. No owner on GitHub can have a dot in its name. */
const TRASH = '.trash';

export function cacheDir(): string {
  return process.env.DETANGLED_CACHE ?? join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'detangled');
}

/** Marks a file or directory of the cache as used now. */
export function touch(path: string): void {
  const now = new Date();
  try { utimesSync(path, now, now); } catch { /* only its age is lost */ }
}

const list = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };

/** Whether `dir` is a repository made here: commits fetched by id, with no files checked
 *  out and no branches. $DETANGLED_CACHE can point anywhere, and someone's own clone under
 *  a directory called `repos` is not ours to delete. */
function madeHere(dir: string): boolean {
  const git = join(dir, '.git');
  return list(dir).join() === '.git' && !existsSync(join(git, 'index')) && !existsSync(join(git, 'packed-refs'))
    && list(join(git, 'refs', 'heads')).length === 0;
}

/** Drops what has not been used for `days`. Called before any work starts: a repository
 *  must not go while it is being read. */
export function pruneCache(root = cacheDir(), days = CACHE_DAYS): void {
  const before = Date.now() - days * 86_400_000;
  const old = (path: string) => { try { return statSync(path).mtimeMs < before; } catch { return false; } };
  const each = (kind: string, fn: (dir: string) => void) => {
    for (const owner of list(join(root, kind))) {
      if (owner === TRASH) continue;
      for (const name of list(join(root, kind, owner))) fn(join(root, kind, owner, name));
    }
  };
  each('graphs', (dir) => {
    for (const f of list(dir)) if (GRAPH_FILE.test(f) && old(join(dir, f))) rmSync(join(dir, f), { force: true });
  });
  const trash = join(root, 'repos', TRASH);
  each('repos', (dir) => {
    if (!old(dir) || !madeHere(dir)) return;
    // Moved aside first: one half deleted would look like a repository, and fail as one.
    try {
      mkdirSync(trash, { recursive: true });
      renameSync(dir, join(trash, `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`));
    } catch { /* in use or read-only: next time */ }
  });
  try { rmSync(trash, { recursive: true, force: true }); } catch { /* next time */ }
}
