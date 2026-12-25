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
import { hiddenShowcase, keepDays, listGraphs, pruneLibrary, removeGraphs, saveGraph } from './library.js';
import { pruneCache } from './cache.js';
import { viewerApi } from './api.js';
import { fetchPr, pinPr, prGraph, prGraphId, prRange, prTitle, VERSION } from './github.js';
import { parsePrRef, type PrRef } from './pr.js';
import { SHOWCASE } from './showcase.js';

const HELP = `detangled: review a pull request in dependency order

Usage: detangled [<base> | <base>..<head> | <base>...<head> | <pull request URL>] [options]
       detangled --open [<range or URL>...] [options]
       detangled app [--port <n>] [--no-browser]

\`detangled app\` opens the viewer's map with a showcase of open-source pull requests on
it. Its drawer lists your own (through your \`gh\` login), and any PR's URL pasted into the
search box opens that one. It needs no repository.

With no range, compares HEAD with its merge-base on origin/main, main or master. A GitHub
pull request's URL stands for its range, and needs no repository: it is fetched through
your \`gh\` login.

Options:
  -w, --worktree        compare <base> (default HEAD) with the working tree, untracked files
                        included
      --no-untracked    with -w, leave untracked files out
  -f, --format <fmt>    list (default), patch, json, dot, mermaid, html, yaml
  -p, --patch           same as --format patch: print the hunks in reading order
  -U, --context <n>     unchanged lines shown around each change (default 3; 0 for none)
  -o, --open            open the ranges in the graph viewer on 127.0.0.1; one map place per
                        range. A range with no changes is left out
      --port <n>        port for --open and app (default 4477)
      --host <addr>     address for --open and app to listen on (default 127.0.0.1). Use
                        0.0.0.0 to reach it from other devices: it prints links carrying a
                        pairing key, and refuses any browser that hasn't opened one
      --no-browser      with --open, print the URL without launching a browser
  -C <dir>              run as if started in <dir>
      --color / --no-color
  -v, --version
  -h, --help

Reads TypeScript, JavaScript, Python, Java, Go, Rust, Haskell, Clojure and SQL migrations.
Each changed declaration (function, class, member, type, variable) is one node. A node
depends on another when its changed lines reference a name the other declares, resolved
through imports, re-exports, tsconfig paths and workspace packages. Cycles are grouped;
ties put types first, tests last, then file and line order.
yaml is a Detangled graph: folders and files as groups, dependencies as edges.
`;

/** A range analysed, with what naming it takes: what every output format is written from. */
interface Source {
  range: Range;
  analysis: Analysis;
  title: string;
  repo: Repo;
  /** Set when the range is a pull request's. */
  pr?: PrRef;
}

/** The output formats, by the name -f takes. A new one is an entry here and a line in HELP. */
const FORMATS: Record<string, (s: Source, style: Style) => string> = {
  list: (s, style) => renderList(s.analysis, s.range, style),
  patch: (s, style) => renderPatch(s.analysis, s.range, style),
  json: (s) => renderJson(s.analysis, s.range),
  dot: (s) => renderDot(s.analysis),
  mermaid: (s) => renderMermaid(s.analysis),
  html: (s) => renderHtml(s.analysis, s.range),
  yaml: (s) => renderDetangled(s.analysis, s.range, s.title, s.pr),
};

interface SourceOptions { dir: string; worktree: boolean; untracked: boolean; context: number | undefined }

/** Analyses what a range argument names: a pull request by its URL, else a range of the
 *  repository in `dir`. Only a URL is taken for a pull request, since `owner/name#1` is
 *  also a name a branch can have. */
async function analyze(spec: string | undefined, o: SourceOptions): Promise<Source> {
  const options = { context: o.context };
  const pr = spec && /^https?:/.test(spec) ? parsePrRef(spec) : null;
  if (pr) {
    if (o.worktree) throw new Error(`--worktree compares with the working tree, and ${pr.repo}#${pr.number} is a pull request`);
    process.stderr.write(`detangled: fetching ${pr.repo}#${pr.number}\n`);
    const pin = await pinPr(pr);
    const repo = await fetchPr(pin);
    const range = prRange(pin);
    return { range, repo, analysis: await analyzeRange(repo, range, options), title: prTitle(pin), pr: { repo: pin.repo, number: pin.number } };
  }
  const repo = Repo.open(o.dir);
  const range = resolveRange(repo, spec, o.worktree);
  if (range.head === null && o.untracked) {
    range.untracked = repo.untracked();
    const n = range.untracked.length;
    if (n) process.stderr.write(`detangled: including ${n} untracked file${n === 1 ? '' : 's'}; --no-untracked leaves ${n === 1 ? 'it' : 'them'} out\n`);
  }
  return { range, repo, analysis: await analyzeRange(repo, range, options), title: titleOf(repo, range) };
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      worktree: { type: 'boolean', short: 'w' },
      'no-untracked': { type: 'boolean' },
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
    const { url, remoteUrls, pairKey } = await serve(graphs, { port, host: values.host, api: viewerApi() });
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

  const cleanUp = () => {
    pruneCache();
    const gone = pruneLibrary();
    if (gone) process.stderr.write(`detangled: ${gone} graph${gone === 1 ? '' : 's'} not opened for ${keepDays()} days left the library\n`);
  };

  if (positionals[0] === 'app' && !values.open) {
    if (positionals.length > 1) throw new Error('`detangled app` takes no range');
    cleanUp();
    const hidden = hiddenShowcase();
    const showcase = SHOWCASE.filter((pin) => !hidden.has(prGraphId(pin)));
    // The showcase goes on the map, so a browser that has never been here opens onto
    // places rather than an empty field. Analysed once, then read from the disk cache.
    if (showcase.length) process.stderr.write(`detangled: preparing ${showcase.length} showcase pull requests\n`);
    const settled = await Promise.allSettled(showcase.map((pin) => prGraph(pin)));
    const graphs: LocalGraph[] = [];
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') graphs.push(r.value);
      else process.stderr.write(`detangled: skipping ${showcase[i].repo}#${showcase[i].number}: ${r.reason instanceof Error ? r.reason.message : r.reason}\n`);
    });
    // The library (everything opened before), then whichever showcase PRs it doesn't hold
    // and nobody has taken off the map.
    const all = () => {
      const lib = listGraphs();
      const without = new Set([...lib.map((g) => g.id), ...hiddenShowcase()]);
      return [...lib, ...graphs.filter((g) => !without.has(g.id))];
    };
    return launch(all, (url) => (graphs.length ? `${url}/map#g/${encodeURIComponent(graphs[0].id)}` : `${url}/map`));
  }

  const options: SourceOptions = { dir: values.C ?? process.cwd(), worktree: !!values.worktree, untracked: !values['no-untracked'], context };

  if (values.open) {
    cleanUp();
    const graphs: LocalGraph[] = [];
    for (const spec of positionals.length ? positionals : [undefined]) {
      const source = await analyze(spec, options);
      const { range, analysis, title, repo, pr } = source;
      if (!analysis.stats.nodes) {
        process.stderr.write(`detangled: ${range.label}: no changes, so there is nothing to open\n`);
        continue;
      }
      const id = pr ? prGraphId(pr)
        : 'detangled-' + createHash('sha1').update(`${repo.root}\0${range.base}\0${range.head ?? 'worktree'}`).digest('hex').slice(0, 12);
      process.stderr.write(`detangled: ${range.label}: ${analysis.stats.nodes} changes, ${analysis.stats.edges} dependencies\n`);
      graphs.push({ id, title, yaml: FORMATS.yaml(source, style(false)) });
    }
    // Nothing to show: what the library holds from earlier runs stays as it is.
    if (!graphs.length) return 0;
    // These ranges are what this run is about: earlier runs' ranges leave the library,
    // and the pull requests opened before stay.
    const ids = new Set(graphs.map((g) => g.id));
    if (graphs.some((g) => g.id.startsWith('detangled-'))) removeGraphs((id) => id.startsWith('detangled-') && !ids.has(id));
    for (const g of graphs) saveGraph(g);
    return launch(() => listGraphs(), (url) => (graphs.length === 1 ? `${url}/map#g/${encodeURIComponent(graphs[0].id)}` : `${url}/map`));
  }

  if (positionals.length > 1) throw new Error('expected at most one range argument (several are allowed with --open)');
  const format = values.patch ? 'patch' : (values.format ?? 'list');
  if (!Object.hasOwn(FORMATS, format)) throw new Error(`unknown format: ${format} (use ${Object.keys(FORMATS).join(', ')})`);
  const source = await analyze(positionals[0], options);

  const color = values['no-color'] ? false : values.color ? true : !!process.stdout.isTTY && !process.env.NO_COLOR;
  process.stdout.write(FORMATS[format](source, style(color)));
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
