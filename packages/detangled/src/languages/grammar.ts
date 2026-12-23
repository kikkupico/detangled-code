// Tree-sitter grammars, as WebAssembly. Python's ships in the package (grammars/), so the
// common languages work offline from the start. The rest are downloaded the first time a
// diff needs one, and kept in the cache. A download is one file at a fixed version, run only
// if its checksum is the one written here: nothing the host serves later can change it.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Language as Grammar, Parser } from 'web-tree-sitter';
import { cacheDir } from '../cache.js';

/** A grammar that is not in the package. */
export interface RemoteGrammar {
  name: string;
  url: string;
  sha256: string;
  /** For the message, before anything is fetched */
  size: string;
}

// Started once, here: starting it again drops what was loaded.
const started = Parser.init();

async function parserOf(wasm: Uint8Array): Promise<Parser> {
  await started;
  const parser = new Parser();
  parser.setLanguage(await Grammar.load(wasm));
  return parser;
}

/** A parser for a grammar in the package. This file runs as dist/src/languages/grammar.js. */
export const bundledParser = (name: string): Promise<Parser> =>
  parserOf(readFileSync(new URL(`../../../grammars/tree-sitter-${name}.wasm`, import.meta.url)));

/** The grammar's bytes, from `dir` when an earlier run left them there, else from its URL. */
export async function grammarBytes(g: RemoteGrammar, dir = join(cacheDir(), 'grammars')): Promise<Uint8Array> {
  const good = (b: Uint8Array) => createHash('sha256').update(b).digest('hex') === g.sha256;
  const file = join(dir, `${g.name}-${g.sha256.slice(0, 12)}.wasm`);
  try {
    const kept = readFileSync(file);
    if (good(kept)) return kept;
  } catch { /* not here yet */ }

  process.stderr.write(`detangled: downloading the ${g.name} grammar (${g.size}, once)\n`);
  const res = await fetch(g.url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${g.url} answered ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!good(bytes)) throw new Error(`${g.url} is not the file expected (its checksum differs)`);
  try {
    mkdirSync(dir, { recursive: true });
    // Another run may be reading: the file appears whole or not at all.
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, file);
  } catch { /* a cache that can't be written costs the next run a download */ }
  return bytes;
}

export const remoteParser = async (g: RemoteGrammar): Promise<Parser> => parserOf(await grammarBytes(g));
