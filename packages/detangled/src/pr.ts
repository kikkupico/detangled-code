// What names a pull request. Read by the CLI and by the viewer's search box, so the two
// cannot disagree about a URL: app/src/searchSections.ts imports this file, which is
// why it imports nothing itself.

export interface PrRef { repo: string; number: number }

const REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/;

/** `owner/name` as GitHub spells it. Rejects `.` and `..`: the name becomes a cache path. */
export function validRepo(repo: unknown): repo is string {
  return typeof repo === 'string' && REPO_RE.test(repo) && !repo.split('/').some((s) => s === '.' || s === '..');
}

export function validNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 1e9;
}

/** `owner/name#123`, `owner/name/pull/123`, or the URL of any page of a github.com pull
 *  request (its files, one commit, a comment). */
export function parsePrRef(text: string): PrRef | null {
  const t = text.trim().replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '');
  const m = /^([^/\s#]+\/[^/\s#]+)(?:#(\d+)|\/pulls?\/(\d+)(?:[/?#].*)?)$/.exec(t);
  if (!m) return null;
  const ref = { repo: m[1], number: Number(m[2] ?? m[3]) };
  return validRepo(ref.repo) && validNumber(ref.number) ? ref : null;
}
