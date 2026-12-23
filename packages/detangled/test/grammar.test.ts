// Grammars that are downloaded when a diff first needs them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grammarBytes } from '../src/languages/grammar.js';
import { languageOf, LANGUAGES, prepareLanguages } from '../src/languages/index.js';

test('a grammar is downloaded once, checked, and refused when it is not the pinned file', async () => {
  let body = 'grammar', status = 200, hits = 0, drops = 0;
  const server = createServer((req, res) => { if (drops > 0) { drops--; req.socket.destroy(); return; } hits++; res.statusCode = status; res.end(body); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'detangled-'));
  const g = { name: 'x', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/x.wasm`, sha256: createHash('sha256').update(body).digest('hex'), size: '7 B' };
  const text = async () => Buffer.from(await grammarBytes(g, dir)).toString();
  try {
    body = 'something else';
    await assert.rejects(text(), /checksum/);
    status = 503;
    await assert.rejects(text(), /503/);
    assert.deepEqual(readdirSync(dir), [], 'nothing refused is kept');
    body = 'grammar'; status = 200; hits = 0;
    assert.equal(await text(), 'grammar');
    assert.equal(await text(), 'grammar');
    assert.equal(hits, 1, 'the second is from the cache');
    writeFileSync(join(dir, readdirSync(dir)[0]), 'damaged');
    assert.equal(await text(), 'grammar');
    assert.equal(hits, 2, 'a damaged copy is fetched again');
    rmSync(dir, { recursive: true });
    drops = 2;
    assert.equal(await text(), 'grammar', 'a dropped connection is tried again');
    rmSync(dir, { recursive: true });
    drops = 3;
    await assert.rejects(text(), /could not be reached \(.+\)/, 'and in the end says why');
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a language that cannot be prepared is left out until it can be', async () => {
  let works = false, tries = 0;
  const lang = { ...LANGUAGES[0], name: 'odd', ext: /\.odd$/, prepare: async () => { tries++; if (!works) throw new Error('offline'); } };
  LANGUAGES.push(lang);
  try {
    assert.deepEqual(await prepareLanguages(['a.ts', 'b.py']), []);
    assert.equal(tries, 0, 'only for a diff that has such files');
    assert.deepEqual(await Promise.all([prepareLanguages(['a.odd']), prepareLanguages(['a.odd'])]), [['odd'], ['odd']]);
    assert.equal(tries, 1, 'asked for twice at once, tried once');
    assert.equal(languageOf('a.odd'), null);
    works = true;
    assert.deepEqual(await prepareLanguages(['a.odd']), []);
    assert.equal(languageOf('a.odd'), lang);
  } finally {
    LANGUAGES.pop();
  }
});
