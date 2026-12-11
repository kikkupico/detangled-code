import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { listGraphs, removeGraphs, saveGraph } from '../src/library.js';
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
