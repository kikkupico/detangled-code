import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { hostname, networkInterfaces } from 'node:os';

/** The viewer's one origin. Changing it orphans every graph stored under the old one. */
export const DEFAULT_PORT = 4477;

/** What an API route answers: a status and a JSON body. */
export interface ApiReply { status: number; body: unknown }

/** Answers `/api/*` beyond the graphs list, or null when it doesn't know the path. Only
 *  called once the request has shown the page's token. */
export type ApiHandler = (req: { method: string; path: string; query: URLSearchParams; body: unknown }) => Promise<ApiReply | null>;

export interface LocalGraph {
  /** Stable for the same repository and range, so a reload lands on the same graph. */
  id: string;
  title: string;
  yaml: string;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
};

/**
 * The viewer's built files: $DETANGLED_VIEWER, the copy shipped inside the package, or the
 * app's build output when running from the repository.
 */
export function viewerDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [process.env.DETANGLED_VIEWER, join(here, '../../viewer'), join(here, '../../../../app/dist')];
  for (const c of candidates) if (c && existsSync(join(c, 'index.html'))) return resolve(c);
  throw new Error('viewer not built: run `npm run build` in app/ (or set DETANGLED_VIEWER)');
}

/**
 * Serves the viewer and the graphs on 127.0.0.1 only. Requests whose Host header is not
 * this address are refused, so a web page elsewhere cannot read the code through DNS
 * rebinding. Resolves with the base URL once listening.
 *
 * The port is fixed, never searched for, so the viewer's URL stays the same from run to
 * run. `localhost` is redirected to 127.0.0.1 rather than served as a second origin.
 * The viewer keeps nothing in the browser: its graphs come from here on every load
 * (library.ts).
 *
 * With `host` set beyond loopback the server answers other devices too, but only after
 * they have paired with the key it prints (`?key=` once, then a cookie).
 *
 * The API can run git and gh with the user's credentials, so every `/api/*` request must
 * carry the token minted at launch and written into the page this server hands out. A
 * page on another site can't read it, and can't send the header without a CORS preflight,
 * which is refused. A request from a browser must also come from this origin.
 */
export interface ServeOptions {
  port?: number;
  /** Address to listen on. Anything but loopback opens the server to the network, and
   *  then every request must first pair with the key the server prints (see below). */
  host?: string;
  root?: string;
  api?: ApiHandler;
  token?: string;
}

export interface Served {
  /** This machine's own address for the server. */
  url: string;
  /** Where other devices can reach it, when listening beyond loopback. */
  remoteUrls: string[];
  /** Set when listening beyond loopback: a link must carry it as `?key=` once. */
  pairKey: string | null;
  token: string;
  close(): void;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
const PAIR_COOKIE = 'detangled_pair';

/** `target` with `?key=` added before any `#fragment`, for a server that wants pairing. */
export function withKey(target: string, key: string | null): string {
  if (!key) return target;
  const hash = target.indexOf('#');
  const [path, frag] = hash < 0 ? [target, ''] : [target.slice(0, hash), target.slice(hash)];
  return `${path}${path.includes('?') ? '&' : '?'}key=${key}${frag}`;
}

// Compared as bytes: two strings of one length can differ in bytes, and timingSafeEqual
// throws on that. `a` comes from the network.
const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** An address as a URL writes it: IPv6 in brackets. */
const inUrl = (address: string) => (address.includes(':') ? `[${address}]` : address);

/** The address this machine's own browser uses: what the server is bound to, and 127.0.0.1
 *  when that is every interface. `localhost` may be bound as ::1, so `actual`, the address
 *  the system chose, decides. */
function ownAddress(bind: string, actual: string): string {
  if (bind === '0.0.0.0' || bind === '::') return '127.0.0.1';
  return inUrl(LOOPBACK.has(bind) ? actual : bind);
}

/** Addresses this machine answers on, for the links printed when serving to the network. */
function localAddresses(bound: string): string[] {
  if (bound !== '0.0.0.0' && bound !== '::') return [inUrl(bound)];
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.internal) continue;
      if (a.family === 'IPv4') out.push(a.address);
      else if (bound === '::' && !a.address.startsWith('fe80')) out.push(inUrl(a.address));
    }
  }
  return out;
}

/** The graphs the viewer shows: a fixed list, or a function read on every request so a
 *  graph saved while the server runs (a pull request opened from the viewer) is there on
 *  the next load. */
export type GraphSource = LocalGraph[] | (() => LocalGraph[]);

export function serve(graphs: GraphSource, opts: ServeOptions = {}): Promise<Served> {
  const root = opts.root ?? viewerDir();
  const indexFile = join(root, 'index.html');
  readFileSync(indexFile); // fail at startup, not on the first request, if there's no viewer
  // The viewer keeps nothing in the browser: this is its whole library, every load.
  const body = () => Buffer.from(JSON.stringify({ graphs: typeof graphs === 'function' ? graphs() : graphs }));
  const token = opts.token ?? randomBytes(24).toString('hex');
  const page = () => readFileSync(indexFile, 'utf8')
    .replace('</head>', `<meta name="detangled-token" content="${token}"></head>`);
  const bind = opts.host ?? '127.0.0.1';
  // Beyond loopback anyone on the network can ask for the page, and with it the token.
  // So the page itself is behind a key: the printed link carries it once, the server
  // answers with a cookie, and every request after that must bring the cookie back.
  const pairKey = LOOPBACK.has(bind) ? null : randomBytes(24).toString('hex');
  let canonical = '';
  let alias = '';
  let allowedHosts = new Set<string>();

  const paired = (req: IncomingMessage) => {
    if (!pairKey) return true;
    const m = new RegExp(`(?:^|;\\s*)${PAIR_COOKIE}=([0-9a-f]+)`).exec(req.headers.cookie ?? '');
    return !!m && sameSecret(m[1], pairKey);
  };

  // Nothing a request does may stop the server: a viewer being rebuilt has no index.html
  // for a moment, and a file can go between the check and the read.
  const failed = (res: ServerResponse, e: unknown) => {
    if (res.headersSent || res.destroyed) { res.destroy(); return; }
    res.writeHead(500, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' })
      .end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
  };
  const handle = (req: IncomingMessage, res: ServerResponse) => {
    try { route(req, res); } catch (e) { failed(res, e); }
  };

  const route = (req: IncomingMessage, res: ServerResponse) => {
    const host = req.headers.host ?? '';
    if (host === alias) { res.writeHead(308, { Location: `http://${canonical}${req.url ?? '/'}` }).end(); return; }
    if (!allowedHosts.has(host)) { res.writeHead(403).end('forbidden host'); return; }
    if (pairKey) {
      let u: URL;
      try { u = new URL(req.url ?? '/', 'http://x'); } catch { res.writeHead(400).end(); return; }
      const offered = u.searchParams.get('key');
      if (offered !== null && sameSecret(offered, pairKey)) {
        u.searchParams.delete('key');
        res.writeHead(303, {
          'Set-Cookie': `${PAIR_COOKIE}=${pairKey}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`,
          Location: u.pathname + u.search,
          'Cache-Control': 'no-store',
        }).end();
        return;
      }
      if (!paired(req)) {
        res.writeHead(401, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store' })
          .end('<!doctype html><meta charset="utf-8"><title>detangled</title><p style="font:16px system-ui;margin:3em">Open the link <code>detangled</code> printed in its terminal: it carries the key for this server.</p>');
        return;
      }
    }
    let url: URL;
    let path: string;
    try { url = new URL(req.url ?? '/', 'http://x'); path = decodeURIComponent(url.pathname); }
    catch { res.writeHead(400).end(); return; }
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
    if (path.startsWith('/api/')) {
      // A client that hangs up halfway through its body rejects the read of it.
      handleApi(req, res, path, url.searchParams, headers).catch((e) => failed(res, e));
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    // The body is read before the headers are written, so a failed read can still answer 500.
    const send = (type: string, content: Buffer | string) =>
      res.writeHead(200, { ...headers, 'Content-Type': type }).end(req.method === 'HEAD' ? undefined : content);
    const sendPage = () => send(TYPES['.html'], page());
    if (path === '/index.html') { sendPage(); return; }
    const file = normalize(join(root, path));
    if ((file === root || file.startsWith(root + sep)) && existsSync(file) && statSync(file).isFile()) {
      send(TYPES[extname(file)] ?? 'application/octet-stream', readFileSync(file));
      return;
    }
    // A missing file is a 404, not the app: a stale or missing asset served as HTML
    // fails silently as a blank page.
    if (extname(path)) { res.writeHead(404, headers).end(); return; }
    // Client-side routes (/map, …) get the app, read per request so a rebuilt viewer is
    // picked up without restarting.
    sendPage();
  };

  const handleApi = async (req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams, headers: Record<string, string>) => {
    const reply = (status: number, value: unknown) =>
      res.writeHead(status, { ...headers, 'Content-Type': TYPES['.json'] }).end(JSON.stringify(value));
    if (req.headers['x-detangled-token'] !== token) { reply(403, { error: 'missing or wrong token' }); return; }
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://${req.headers.host}`) { reply(403, { error: 'foreign origin' }); return; }
    if (req.method !== 'GET' && req.method !== 'POST') { reply(405, { error: 'method not allowed' }); return; }

    let parsed: unknown = undefined;
    if (req.method === 'POST') {
      if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) { reply(415, { error: 'expected JSON' }); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of req) {
        size += (c as Buffer).length;
        if (size > 64 * 1024) { reply(413, { error: 'too large' }); return; }
        chunks.push(c as Buffer);
      }
      try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { reply(400, { error: 'bad JSON' }); return; }
    }

    if (path === '/api/local/graphs' && req.method === 'GET') {
      const list = body();
      res.writeHead(200, { ...headers, 'Content-Type': TYPES['.json'] }).end(list);
      return;
    }
    try {
      const out = opts.api ? await opts.api({ method: req.method, path, query, body: parsed }) : null;
      if (out) reply(out.status, out.body);
      else reply(404, { error: 'no such endpoint' });
    } catch (e) {
      reply(500, { error: e instanceof Error ? e.message : String(e) });
    }
  };

  const port = opts.port ?? DEFAULT_PORT;
  return new Promise((done, fail) => {
    const server = createServer(handle);
    server.once('error', (e: NodeJS.ErrnoException) => {
      fail(e.code === 'EADDRINUSE'
        ? new Error(`port ${port} is in use (is another \`detangled --open\` running?). Stop it, or pass --port`)
        : e);
    });
    server.listen(port, bind, () => {
      const p = (server.address() as { port: number }).port;
      canonical = `${ownAddress(bind, (server.address() as { address: string }).address)}:${p}`;
      alias = `localhost:${p}`;
      const remote = pairKey ? localAddresses(bind).map((a) => `${a}:${p}`) : [];
      const names = pairKey ? [hostname(), `${hostname().replace(/\.local$/, '')}.local`].map((h) => `${h}:${p}`) : [];
      allowedHosts = new Set([canonical, ...remote, ...names]);
      done({
        url: `http://${canonical}`,
        remoteUrls: remote.map((h) => `http://${h}`),
        pairKey,
        token,
        close: () => server.close(),
      });
    });
  });
}

export function openBrowser(url: string): void {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]];
  try {
    spawn(cmd, args as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  } catch { /* the URL is printed either way */ }
}
