import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { connect } from 'node:net';
import { serve, withKey } from '../src/serve.js';
import { viewerApi } from '../src/api.js';
import { prGraphId } from '../src/github.js';
import { parsePrRef, validRepo } from '../src/pr.js';
import { hiddenShowcase, listGraphs, saveGraph } from '../src/library.js';
import { SHOWCASE } from '../src/showcase.js';

function get(url: string, path: string, host?: string, headers: Record<string, string> = {}, method = 'GET', body?: string): Promise<{ status: number; type: string; body: string; cookie?: string; location?: string }> {
  const u = new URL(url);
  return new Promise((done, fail) => {
    const req = request({ host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port, path, method, headers: { ...(host ? { Host: host } : {}), ...headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => done({
        status: res.statusCode ?? 0, type: String(res.headers['content-type'] ?? ''), body,
        cookie: res.headers['set-cookie']?.[0]?.split(';')[0], location: res.headers.location,
      }));
    });
    req.on('error', fail);
    req.end(body);
  });
}

test('serve: graphs, the app, and nothing it should not hand out', async () => {
  const root = mkdtempSync(join(tmpdir(), 'detangled-viewer-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>v1</title>');
  writeFileSync(join(root, 'assets', 'app.js'), 'console.log(1)');
  const server = await serve([{ id: 'detangled-x', title: 'X', yaml: 'meta: {}' }], { port: 4800, root });
  try {
    const graphs = await get(server.url, '/api/local/graphs', undefined, { 'X-Detangled-Token': server.token });
    assert.equal(graphs.status, 200);
    assert.match(graphs.type, /json/);
    assert.equal(JSON.parse(graphs.body).graphs[0].id, 'detangled-x');

    assert.equal((await get(server.url, '/assets/app.js')).status, 200);
    // Client routes get the app; a missing asset is a 404, never the app as HTML.
    assert.match((await get(server.url, '/map')).body, /v1/);
    assert.equal((await get(server.url, '/assets/gone-1234.js')).status, 404);

    // The app is read per request, so a rebuilt viewer shows without a restart.
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>v2</title>');
    assert.match((await get(server.url, '/map')).body, /v2/);

    // DNS rebinding: a foreign Host is refused. Bad escapes are a 400, not a crash.
    assert.equal((await get(server.url, '/api/local/graphs', 'evil.example')).status, 403);
    // localhost is a different origin, with different storage: send it to the one origin.
    const aliased = await get(server.url, '/map', 'localhost:4800');
    assert.equal(aliased.status, 308);
    assert.equal((await get(server.url, '/%E0%A4%A')).status, 400);
    // Traversal never leaves the viewer directory.
    const out = await get(server.url, '/../../../../etc/passwd');
    assert.ok(!out.body.includes('root:'));
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('serve: a busy port is an error, not a move to another origin', async () => {
  const root = mkdtempSync(join(tmpdir(), 'detangled-viewer-'));
  writeFileSync(join(root, 'index.html'), '<!doctype html>');
  const first = await serve([], { port: 4801, root });
  try {
    await assert.rejects(serve([], { port: 4801, root }), /port 4801 is in use/);
  } finally {
    first.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('serve: the API answers only the page it served', async () => {
  const root = mkdtempSync(join(tmpdir(), 'detangled-viewer-'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><html><head><title>v</title></head></html>');
  const server = await serve([], { port: 4802, root, api: viewerApi({ cache: join(root, 'cache'), library: join(root, 'library') }) });
  const auth = { 'X-Detangled-Token': server.token };
  try {
    // The token is in the page, however the page is asked for.
    for (const path of ['/', '/map', '/index.html']) {
      assert.ok((await get(server.url, path)).body.includes(`content="${server.token}"`), path);
    }
    // No token, a wrong one, or another site's origin: refused before any handler runs.
    // (An unknown endpoint is a 404 once the request is let in, so 403 means refused at the door.)
    assert.equal((await get(server.url, '/api/nope')).status, 403);
    assert.equal((await get(server.url, '/api/nope', undefined, { 'X-Detangled-Token': 'nope' })).status, 403);
    assert.equal((await get(server.url, '/api/nope', undefined, { ...auth, Origin: 'https://evil.example' })).status, 403);
    assert.equal((await get(server.url, '/api/nope', undefined, { ...auth, Origin: 'http://127.0.0.1:4802' })).status, 404);
    // A preflight gets no CORS grant.
    const pre = await get(server.url, '/api/prs/graph', undefined, { Origin: 'https://evil.example' }, 'OPTIONS');
    assert.equal(pre.status, 403);

    const post = (body: string, type = 'application/json') =>
      get(server.url, '/api/prs/graph', undefined, { ...auth, 'Content-Type': type }, 'POST', body);
    assert.equal((await post('{"repo":"../../etc","number":1}')).status, 400);
    assert.equal((await post('{"repo":"a/..","number":1}')).status, 400);
    assert.equal((await post('{"repo":"a/b","number":-1}')).status, 400);
    assert.equal((await post('{"repo":"a/b","number":1}', 'text/plain')).status, 415);
    assert.equal((await post('not json')).status, 400);
    assert.equal((await get(server.url, '/api/prs?list=everything', undefined, auth)).status, 400);

    for (const p of SHOWCASE) assert.ok(validRepo(p.repo), p.repo);
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('serve: a graph can be taken out of the library and put back', async () => {
  const root = mkdtempSync(join(tmpdir(), 'detangled-viewer-'));
  const library = join(root, 'library');
  writeFileSync(join(root, 'index.html'), '<!doctype html><html><head></head></html>');
  const server = await serve(() => listGraphs(library), { port: 4827, root, api: viewerApi({ library }) });
  const auth = { 'X-Detangled-Token': server.token, 'Content-Type': 'application/json' };
  const post = async (what: string, id: unknown) => (await get(server.url, `/api/local/${what}`, undefined, auth, 'POST', JSON.stringify({ id }))).status;
  const ids = () => listGraphs(library).map((g) => g.id);
  try {
    saveGraph({ id: 'pr-a-b-1', title: 'One', yaml: 'x: 1', savedAt: 2 }, library);
    saveGraph({ id: 'pr-a-b-2', title: 'Two', yaml: 'x: 2', savedAt: 1 }, library);
    assert.equal(await post('remove', 'pr-a-b-1'), 200);
    assert.deepEqual(ids(), ['pr-a-b-2']);
    assert.equal(await post('restore', 'pr-a-b-1'), 200);
    assert.deepEqual(listGraphs(library)[0], { id: 'pr-a-b-1', title: 'One', yaml: 'x: 1' }, 'the same graph, in the same place');

    assert.equal(await post('restore', 'pr-a-b-1'), 404, 'only what was removed');
    assert.equal(await post('remove', 'pr-a-b-9'), 404);
    for (const bad of ['../../etc/passwd', '', 7, undefined]) assert.equal(await post('remove', bad), 400, String(bad));
    assert.equal(await post('nope', 'pr-a-b-1'), 404);
    assert.equal(await post('opened', 'pr-a-b-1'), 200);

    // One of the showcase is on the map without being in the library: taking it off is remembered.
    const shown = prGraphId(SHOWCASE[0]);
    assert.equal(await post('remove', shown), 200);
    assert.deepEqual([...hiddenShowcase(library)], [shown]);
    assert.deepEqual(ids(), ['pr-a-b-1', 'pr-a-b-2'], 'and the note of it is not a graph');
    assert.equal(await post('restore', shown), 200);
    assert.deepEqual([...hiddenShowcase(library)], []);
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('parsePrRef: URLs and short forms, nothing else', () => {
  assert.deepEqual(parsePrRef('https://github.com/honojs/hono/pull/5693'), { repo: 'honojs/hono', number: 5693 });
  assert.deepEqual(parsePrRef('https://github.com/honojs/hono/pull/5693/files?w=1'), { repo: 'honojs/hono', number: 5693 });
  assert.deepEqual(parsePrRef('  trpc/trpc#8236 '), { repo: 'trpc/trpc', number: 8236 });
  for (const page of ['/changes', '/files/0a1b2c3..4d5e6f7', '/commits/0a1b2c3', '/#issuecomment-1', '?diff=split']) {
    assert.deepEqual(parsePrRef(`github.com/honojs/hono/pull/5693${page}`), { repo: 'honojs/hono', number: 5693 }, page);
  }
  assert.equal(parsePrRef('https://github.com/honojs/hono/issues/5693'), null);
  assert.equal(parsePrRef('trpc/trpc#8236abc'), null);
  assert.equal(parsePrRef('../x#1'), null);
  assert.equal(parsePrRef('a/b#0'), null);
  assert.equal(parsePrRef('--upload-pack=x/y#1'), null);
});

test('serve: on the network, nothing answers until the browser has paired', async () => {
  const root = mkdtempSync(join(tmpdir(), 'detangled-viewer-'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><html><head></head></html>');
  const server = await serve([], { port: 4803, host: '0.0.0.0', root });
  try {
    assert.ok(server.pairKey && server.pairKey.length >= 32);
    // No key, a wrong key, a foreign host name: refused, and the page (with its token) withheld.
    const bare = await get(server.url, '/map');
    assert.equal(bare.status, 401);
    assert.ok(!bare.body.includes(server.token));
    assert.equal((await get(server.url, '/map?key=' + '0'.repeat(server.pairKey!.length))).status, 401);
    assert.equal((await get(server.url, withKey('/map', server.pairKey), 'evil.example:4803')).status, 403);
    assert.equal((await get(server.url, '/api/nope', undefined, { 'X-Detangled-Token': server.token })).status, 401);

    // The printed link pairs: a cookie, and a redirect that drops the key from the address.
    const pair = await get(server.url, withKey('/map#saved/x', server.pairKey).replace(/#.*/, ''));
    assert.equal(pair.status, 303);
    assert.equal(pair.location, '/map');
    assert.ok(pair.cookie?.startsWith('detangled_pair='));
    const page = await get(server.url, '/map', undefined, { Cookie: pair.cookie! });
    assert.equal(page.status, 200);
    assert.ok(page.body.includes(server.token));
    for (const remote of server.remoteUrls) {
      const h = new URL(remote).host;
      assert.equal((await get(server.url, '/map', h, { Cookie: pair.cookie! })).status, 200, h);
    }
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('withKey: the key goes in the query, before any fragment', () => {
  assert.equal(withKey('http://h:1/prs', null), 'http://h:1/prs');
  assert.equal(withKey('http://h:1/prs', 'k'), 'http://h:1/prs?key=k');
  assert.equal(withKey('http://h:1/map#saved/a', 'k'), 'http://h:1/map?key=k#saved/a');
  assert.equal(withKey('http://h:1/map?view=text#saved/a', 'k'), 'http://h:1/map?view=text&key=k#saved/a');
});

test('serve: no request stops the server', async () => {
  const root = mkdtempSync(join(tmpdir(), 'detangled-viewer-'));
  const index = join(root, 'index.html');
  writeFileSync(index, '<!doctype html><html><head></head></html>');
  const source = () => { throw new Error('library unreadable'); };
  const local = await serve(source, { port: 4820, root });
  const net = await serve([], { port: 4821, host: '0.0.0.0', root });
  const auth = { 'X-Detangled-Token': local.token };
  try {
    // A key as long as the real one in characters but not in bytes, from a browser that
    // has not paired.
    assert.equal((await get(net.url, '/map?key=' + '%C3%A9'.repeat(net.pairKey!.length))).status, 401);

    // A client that hangs up halfway through its body.
    await new Promise<void>((done) => {
      const s = connect(4820, '127.0.0.1');
      s.on('error', () => {});
      s.on('close', () => setTimeout(done, 50));
      s.write(`POST /api/x HTTP/1.1\r\nHost: 127.0.0.1:4820\r\nX-Detangled-Token: ${local.token}\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"a":`);
      setTimeout(() => s.destroy(), 50);
    });

    const graphs = await get(local.url, '/api/local/graphs', undefined, auth);
    assert.equal(graphs.status, 500);
    assert.equal(JSON.parse(graphs.body).error, 'library unreadable');

    // The viewer being rebuilt: no page for a moment, then the new one.
    rmSync(index);
    assert.equal((await get(local.url, '/map')).status, 500);
    writeFileSync(index, '<!doctype html><title>back</title>');
    assert.match((await get(local.url, '/map')).body, /back/);
  } finally {
    local.close();
    net.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('serve: the printed address is the one it listens on', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'detangled-viewer-'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>v</title>');
  try {
    // A port each: the client keeps connections open, and would reuse one to a closed server.
    for (const [i, host] of ['127.0.0.1', 'localhost', '::1'].entries()) {
      let server;
      try { server = await serve([], { port: 4822 + i, host, root }); } catch (e) {
        // A machine without IPv6 (some CI runners) cannot listen on ::1 at all.
        if (host === '::1') { t.diagnostic(`skipped ::1: ${e}`); continue; }
        throw e;
      }
      try {
        assert.equal((await get(server.url, '/map', new URL(server.url).host)).status, 200, host);
        assert.equal(server.pairKey, null, host);
      } finally {
        server.close();
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
