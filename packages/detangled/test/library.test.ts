import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { pruneCache } from '../src/cache.js';
import { listGraphs, pruneLibrary, removeGraphs, saveGraph, touchGraph } from '../src/library.js';
import { serve } from '../src/serve.js';

test('library: saved graphs come back newest first, and a damaged file is skipped', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'detangled-lib-')), 'library');
  assert.deepEqual(listGraphs(dir), []);
  saveGraph({ id: 'pr-a-b-1', title: 'One', yaml: 'meta: {}' }, dir);
  await new Promise((r) => setTimeout(r, 5));
  saveGraph({ id: 'detangled-abc', title: 'Two', yaml: 'meta: {}' }, dir);
  writeFileSync(join(dir, 'broken.json'), '{ not json');
  assert.deepEqual(listGraphs(dir).map((g) => g.id), ['detangled-abc', 'pr-a-b-1']);

  // Saving again replaces, and moves it to the front.
  await new Promise((r) => setTimeout(r, 5));
  saveGraph({ id: 'pr-a-b-1', title: 'One, again', yaml: 'meta: {}' }, dir);
  assert.deepEqual(listGraphs(dir).map((g) => g.title), ['One, again', 'Two']);

  removeGraphs((id) => id.startsWith('detangled-'), dir);
  assert.deepEqual(listGraphs(dir).map((g) => g.id), ['pr-a-b-1']);
});

test('library: an id that is not a plain name is refused, not used as a path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'detangled-lib-'));
  assert.throws(() => saveGraph({ id: '../escape', title: 'x', yaml: '' }, dir), /bad graph id/);
});

test('library: a graph nobody opens for months goes, and opening one keeps it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'detangled-lib-'));
  const age = (name: string, days: number) => { const t = new Date(Date.now() - days * 86_400_000); utimesSync(join(dir, name), t, t); };
  for (const id of ['pr-a-b-1', 'pr-a-b-2', 'pr-a-b-3']) saveGraph({ id, title: id, yaml: 'meta: {}' }, dir);
  writeFileSync(join(dir, 'notes.txt'), 'mine');
  age('pr-a-b-1.json', 91); age('pr-a-b-2.json', 89); age('pr-a-b-3.json', 400); age('notes.txt', 400);
  assert.equal(pruneLibrary(0, dir), 0, '0 keeps everything');
  touchGraph('pr-a-b-3', dir);
  assert.equal(pruneLibrary(90, dir), 1);
  assert.deepEqual(readdirSync(dir).sort(), ['notes.txt', 'pr-a-b-2.json', 'pr-a-b-3.json']);
});

test('cache: what has gone unused is dropped, and nothing detangled did not make', () => {
  const root = mkdtempSync(join(tmpdir(), 'detangled-cache-'));
  const git = (dir: string, ...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  const age = (path: string, days: number) => { const t = new Date(Date.now() - days * 86_400_000); utimesSync(join(root, path), t, t); };
  for (const r of ['repos/o/old', 'repos/o/used', 'repos/me/work', 'repos/me/bare', 'graphs/o/r']) mkdirSync(join(root, r), { recursive: true });
  for (const r of ['old', 'used']) git(join(root, 'repos/o', r), 'init', '-q');
  // Someone's own clones, should the cache be pointed at a directory that holds some: one
  // with files in it, and one with branches but nothing checked out.
  for (const r of ['work', 'bare']) {
    const dir = join(root, 'repos/me', r);
    git(dir, 'init', '-q');
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'x');
  }
  writeFileSync(join(root, 'repos/me/work/a.ts'), '');
  const graph = (n: number) => `graphs/o/r/${n}-0123456789ab-0123456789ab-0.2.8.yaml`;
  for (const f of [graph(1), graph(2), 'graphs/o/r/mine.yaml']) writeFileSync(join(root, f), '');
  for (const old of ['repos/o/old', 'repos/me/work', 'repos/me/bare', graph(1), 'graphs/o/r/mine.yaml']) age(old, 31);

  pruneCache(root);
  assert.deepEqual(readdirSync(join(root, 'repos')).sort(), ['me', 'o']);
  assert.deepEqual(readdirSync(join(root, 'repos/o')), ['used']);
  assert.deepEqual(readdirSync(join(root, 'repos/me')).sort(), ['bare', 'work']);
  assert.deepEqual(readdirSync(join(root, 'graphs/o/r')).sort(), [graph(2).split('/').pop(), 'mine.yaml']);
  pruneCache(join(root, 'not-there'));
});

test('serve: a graph source function is read on every request', async () => {
  const root = mkdtempSync(join(tmpdir(), 'detangled-viewer-'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>v</title>');
  let graphs = [{ id: 'detangled-x', title: 'X', yaml: '' }];
  const server = await serve(() => graphs, { port: 4810, root });
  const ids = () => new Promise<string[]>((done, fail) => {
    const u = new URL(server.url);
    request({ host: u.hostname, port: u.port, path: '/api/local/graphs', headers: { 'X-Detangled-Token': server.token } }, (res) => {
      let body = ''; res.on('data', (c) => (body += c)); res.on('end', () => done(JSON.parse(body).graphs.map((g: { id: string }) => g.id)));
    }).on('error', fail).end();
  });
  try {
    assert.deepEqual(await ids(), ['detangled-x']);
    graphs = [...graphs, { id: 'pr-a-b-2', title: 'Y', yaml: '' }];
    assert.deepEqual(await ids(), ['detangled-x', 'pr-a-b-2']);
  } finally {
    server.close();
  }
});
