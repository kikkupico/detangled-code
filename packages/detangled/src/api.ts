// The viewer's API: what the map's drawer lists, what its search box opens when a pull
// request URL is pasted into it, and taking graphs out of the library.
//
//   GET  /api/prs/status          is gh installed and logged in, and as whom
//   GET  /api/prs?list=<list>     the user's own: mine, review
//   POST /api/prs/graph           { repo, number } → { id, title, yaml }
//   POST /api/local/opened        { id }: it was opened, so it is kept
//   POST /api/local/remove        { id }: out of the library
//   POST /api/local/restore       { id }: back into it, while this server runs
import { GhError, ghStatus, listPrs, pinPr, prGraph, prGraphId, PR_LISTS, type PrList } from './github.js';
import { validNumber, validRepo } from './pr.js';
import type { ApiHandler, ApiReply } from './serve.js';
import { SHOWCASE } from './showcase.js';
import { hideShowcase, safeId, saveGraph, takeGraph, touchGraph, type Saved } from './library.js';

const fail = (status: number, error: string, code?: string): ApiReply => ({ status, body: { error, code } });

const inShowcase = (id: string) => SHOWCASE.some((p) => prGraphId(p) === id);

export function viewerApi(opts: { cache?: string; library?: string } = {}): ApiHandler {
  // What was taken out since the server started, to put back on request.
  const removed = new Map<string, Saved | null>();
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
        const graph = await prGraph(await pinPr({ repo, number }), opts.cache);
        // Into the library, so it is still on the map next time (see library.ts).
        saveGraph(graph, opts.library);
        if (inShowcase(graph.id)) hideShowcase(graph.id, false, opts.library);
        return { status: 200, body: graph };
      }

      if (method === 'POST' && path.startsWith('/api/local/')) {
        const { id } = (body ?? {}) as { id?: unknown };
        const known = ['/api/local/opened', '/api/local/remove', '/api/local/restore'].includes(path);
        if (known && !safeId(id)) return fail(400, 'expected { id }');
        const ok: ApiReply = { status: 200, body: {} };
        if (path === '/api/local/opened') { touchGraph(id as string, opts.library); return ok; }
        if (path === '/api/local/remove') {
          const graph = takeGraph(id as string, opts.library);
          const shown = inShowcase(id as string);
          if (!graph && !shown) return fail(404, 'no such graph in the library');
          if (shown) hideShowcase(id as string, true, opts.library);
          removed.set(id as string, graph);
          return ok;
        }
        if (path === '/api/local/restore') {
          if (!removed.has(id as string)) return fail(404, 'not removed while this server has been running');
          const graph = removed.get(id as string);
          if (graph) saveGraph(graph, opts.library);
          if (inShowcase(id as string)) hideShowcase(id as string, false, opts.library);
          removed.delete(id as string);
          return ok;
        }
      }
      return null;
    } catch (e) {
      if (e instanceof GhError) return fail(e.code === 'failed' ? 502 : 503, e.message, e.code);
      throw e;
    }
  };
}
