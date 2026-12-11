// The viewer's pull request API: what the map's drawer lists, and what its search box
// opens when a pull request URL is pasted into it.
//
//   GET  /api/prs/status          is gh installed and logged in, and as whom
//   GET  /api/prs?list=<list>     the user's own: mine, review
//   POST /api/prs/graph           { repo, number } → { id, title, yaml }
import { GhError, ghStatus, listPrs, prGraph, PR_LISTS, resolvePr, validNumber, validRepo, type PrList } from './github.js';
import { SHOWCASE } from './showcase.js';
import type { ApiHandler, ApiReply } from './serve.js';
import { saveGraph } from './library.js';

const fail = (status: number, error: string, code?: string): ApiReply => ({ status, body: { error, code } });

export function prApi(opts: { cache?: string; library?: string } = {}): ApiHandler {
  return async ({ method, path, query, body }) => {
    try {
      if (method === 'GET' && path === '/api/prs/status') return { status: 200, body: await ghStatus() };

      if (method === 'GET' && path === '/api/prs') {
        const list = query.get('list') as PrList;
        if (!PR_LISTS.includes(list)) return fail(400, `list must be one of ${PR_LISTS.join(', ')}`);
        return { status: 200, body: { prs: await listPrs(list) } };
      }

      if (method === 'POST' && path === '/api/prs/graph') {
        const { repo, number } = (body ?? {}) as { repo?: unknown; number?: unknown };
        if (!validRepo(repo) || !validNumber(number)) return fail(400, 'expected { repo: "owner/name", number }');
        // A showcase PR is already pinned: no gh call, so it opens without a login.
        const pin = SHOWCASE.find((p) => p.repo === repo && p.number === number) ?? await resolvePr({ repo, number });
        const graph = await prGraph(pin, opts.cache);
        // Into the library, so it is still on the map next time (see library.ts).
        saveGraph(graph, opts.library);
        return { status: 200, body: graph };
      }
      return null;
    } catch (e) {
      if (e instanceof GhError) return fail(e.code === 'failed' ? 502 : 503, e.message, e.code);
      throw e;
    }
  };
}
