#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { Repo, resolveRange, type Range } from './git.js';
import type { Analysis } from './graph.js';
import { analyzeRange, titleOf } from './analyze.js';
import { renderDetangled } from './detangled.js';
import { renderHtml } from './html.js';
import { renderDot, renderJson, renderList, renderMermaid, renderPatch, style, type Style } from './render.js';
import { openBrowser, serve, withKey, type GraphSource, type LocalGraph } from './serve.js';
import { listGraphs, removeGraphs, saveGraph } from './library.js';
import { prApi } from './api.js';
import { parsePrRef, prGraph, prGraphId, VERSION } from './github.js';
import { SHOWCASE } from './showcase.js';

const HELP = `detangled: review a pull request in dependency order

Usage: detangled [<base> | <base>..<head> | <base>...<head>] [options]
       detangled --open [<range>...] [options]
       detangled app [--port <n>] [--no-browser]

\`detangled app\` opens the viewer's map with a showcase of open-source pull requests on
it. Its drawer lists your own (through your \`gh\` login), and any PR's URL pasted into the
search box opens that one. It needs no repository.

With no range, compares HEAD with its merge-base on origin/main, main or master.

Options:
  -w, --worktree        compare <base> (default HEAD) with the working tree
  -f, --format <fmt>    list (default), patch, json, dot, mermaid, html, yaml
  -p, --patch           same as --format patch: print the hunks in reading order
  -U, --context <n>     unchanged lines shown around each change (default 3; 0 for none)
  -o, --open            open the ranges in the graph viewer on 127.0.0.1; one map place per range
      --port <n>        port for --open and app (default 4477)
      --host <addr>     address for --open and app to listen on (default 127.0.0.1). Use
                        0.0.0.0 to reach it from other devices: it prints links carrying a
                        pairing key, and refuses any browser that hasn't opened one
      --no-browser      with --open, print the URL without launching a browser
  -C <dir>              run as if started in <dir>
      --color / --no-color
  -v, --version
  -h, --help

Reads TypeScript, JavaScript and Python. Each changed declaration (function, class,
member, type, variable) is one node. A node depends on another when its changed lines
reference a name the other declares, resolved through imports, re-exports and tsconfig
paths. Cycles are grouped; ties put types first, tests last, then file and line order.
yaml is a Detangled graph: folders and files as groups, dependencies as edges.
`;

/** What every output format is written from. */
interface Output { analysis: Analysis; range: Range; repo: Repo; style: Style }

/** The output formats, by the name -f takes. A new one is an entry here and a line in HELP. */
const FORMATS: Record<string, (o: Output) => string> = {
  list: (o) => renderList(o.analysis, o.range, o.style),
  patch: (o) => renderPatch(o.analysis, o.range, o.style),
  json: (o) => renderJson(o.analysis, o.range),
  dot: (o) => renderDot(o.analysis),
  mermaid: (o) => renderMermaid(o.analysis),
  html: (o) => renderHtml(o.analysis, o.range),
  yaml: (o) => renderDetangled(o.analysis, o.range, titleOf(o.repo, o.range)),
};

function analyze(repo: Repo, spec: string | undefined, worktree: boolean, context: number | undefined): { range: Range; analysis: Analysis } {
  const range = resolveRange(repo, spec, worktree);
  if (range.head === null) {
    const left = repo.untracked().length;
    if (left) process.stderr.write(`detangled: ${left} untracked file${left === 1 ? ' is' : 's are'} left out; \`git add -N <file>\` includes one\n`);
  }
  return { range, analysis: analyzeRange(repo, range, { context }) };
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      worktree: { type: 'boolean', short: 'w' },
      format: { type: 'string', short: 'f' },
      patch: { type: 'boolean', short: 'p' },
      open: { type: 'boolean', short: 'o' },
      port: { type: 'string' },
      context: { type: 'string', short: 'U' },
      host: { type: 'string' },
      'no-browser': { type: 'boolean' },
      C: { type: 'string', short: 'C' },
      color: { type: 'boolean' },
      'no-color': { type: 'boolean' },
      version: { type: 'boolean', short: 'v' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  const port = values.port ? Number(values.port) : undefined;
  const context = values.context === undefined ? undefined : Number(values.context);
  if (context !== undefined && !(Number.isInteger(context) && context >= 0)) throw new Error(`bad context: ${values.context}`);
  if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) throw new Error(`bad port: ${values.port}`);
  const launch = async (graphs: GraphSource, path: (url: string) => string) => {
    const { url, remoteUrls, pairKey } = await serve(graphs, { port, host: values.host, api: prApi() });
    const target = withKey(path(url), pairKey);
    process.stderr.write(`detangled: viewing at ${target} (Ctrl-C to stop)\n`);
    if (pairKey) {
      process.stderr.write('detangled: listening on the network; other devices open one of these, which pair them:\n');
      for (const r of remoteUrls) process.stderr.write(`  ${withKey(path(r), pairKey)}\n`);
      process.stderr.write('detangled: anyone with one of these links can use your gh login through this server; share them only with your own devices\n');
    }
    if (!values['no-browser']) openBrowser(target);
    return new Promise<number>(() => {}); // serve until interrupted
  };

  if (positionals[0] === 'app' && !values.open) {
    if (positionals.length > 1) throw new Error('`detangled app` takes no range');
    // The showcase goes on the map, so a browser that has never been here opens onto
    // places rather than an empty field. Analysed once, then read from the disk cache.
    process.stderr.write(`detangled: preparing ${SHOWCASE.length} showcase pull requests\n`);
    const settled = await Promise.allSettled(SHOWCASE.map((pin) => prGraph(pin)));
    const graphs: LocalGraph[] = [];
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') graphs.push(r.value);
      else process.stderr.write(`detangled: skipping ${SHOWCASE[i].repo}#${SHOWCASE[i].number}: ${r.reason instanceof Error ? r.reason.message : r.reason}\n`);
    });
    const first = graphs[0]?.id ?? prGraphId(SHOWCASE[0]);
    // The library (everything opened before), then whichever showcase PRs it doesn't hold.
    const all = () => { const lib = listGraphs(); const have = new Set(lib.map((g) => g.id)); return [...lib, ...graphs.filter((g) => !have.has(g.id))]; };
    return launch(all, (url) => (graphs.length ? `${url}/map#g/${encodeURIComponent(first)}` : `${url}/map`));
  }

  // A range is read from a repository; a pull request is opened in the viewer. Only a URL
  // is taken for one: `owner/name#1` is also a name a branch can have.
  const pr = positionals.filter((p) => /^https?:/.test(p)).map(parsePrRef).find(Boolean);
  if (pr) throw new Error(`${pr.repo}#${pr.number} is a pull request: run \`detangled app\` and paste it into the search box`);

  const repo = Repo.open(values.C ?? process.cwd());

  if (values.open) {
    const specs: (string | undefined)[] = positionals.length ? positionals : [undefined];
    const graphs: LocalGraph[] = specs.map((spec) => {
      const { range, analysis } = analyze(repo, spec, !!values.worktree, context);
      const title = titleOf(repo, range);
      const id = 'detangled-' + createHash('sha1').update(`${repo.root}\0${range.base}\0${range.head ?? 'worktree'}`).digest('hex').slice(0, 12);
      process.stderr.write(`detangled: ${range.label}: ${analysis.stats.nodes} changes, ${analysis.stats.edges} dependencies\n`);
      return { id, title, yaml: renderDetangled(analysis, range, title) };
    });
    // These ranges are what this run is about: earlier runs' ranges leave the library,
    // and the pull requests opened before stay.
    const ids = new Set(graphs.map((g) => g.id));
    removeGraphs((id) => id.startsWith('detangled-') && !ids.has(id));
    for (const g of graphs) saveGraph(g);
    return launch(() => listGraphs(), (url) => (graphs.length === 1 ? `${url}/map#g/${encodeURIComponent(graphs[0].id)}` : `${url}/map`));
  }

  if (positionals.length > 1) throw new Error('expected at most one range argument (several are allowed with --open)');
  const format = values.patch ? 'patch' : (values.format ?? 'list');
  if (!Object.hasOwn(FORMATS, format)) throw new Error(`unknown format: ${format} (use ${Object.keys(FORMATS).join(', ')})`);
  const { range, analysis } = analyze(repo, positionals[0], !!values.worktree, context);

  const color = values['no-color'] ? false : values.color ? true : !!process.stdout.isTTY && !process.env.NO_COLOR;
  process.stdout.write(FORMATS[format]({ analysis, range, repo, style: style(color) }));
  return 0;
}

process.stdout.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EPIPE') process.exit(0);
  throw e;
});

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
  const msg = e instanceof Error ? e.message : String(e);
  process.stderr.write(`detangled: ${msg.split('\n')[0]}\n`);
  process.exitCode = 1;
});
