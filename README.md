<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="app/public/logo-dark.svg" />
    <img src="app/public/logo.svg" alt="detangled" width="320" />
  </picture>
</p>

<p align="center"><b>Review a pull request in dependency order.</b></p>

<p align="center">
  <a href="https://www.npmjs.com/package/detangled"><img src="https://img.shields.io/npm/v/detangled" alt="npm version" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A520-brightgreen" alt="Node.js 20 or later" />
</p>

<p align="center">
  <a href="https://detangled.dev/map"><b>Try the demo</b></a> ·
  <a href="#install">Install</a> ·
  <a href="https://detangled.dev">Website</a>
</p>

A diff lists files by path, but a change doesn't happen that way. **detangled** breaks
a pull request into the declarations it changes (functions, classes, members, types,
variables, test blocks), links each one to what it uses, and orders them topologically: you
meet a type before the function that takes it, a helper beside its caller, and the tests
last.

<a href="https://detangled.dev/map#g/pr-trpc-trpc-8236/n6_retrylink"><img src="https://assets.detangled.dev/landing/node-c209aeb66e.jpg" alt="The detangled viewer on tRPC pull request 8236: the function retryLink with the two types it uses and its diff, beside a map of the change with edges from retryLink to what it uses and what uses it." /></a>

## Why

Code review tools show a pull request file by file, sorted by path. That order says
nothing about the change itself, so you often read code that uses something before you've
seen the thing it uses, and have to hold it in your head or jump around to make sense of it.
The bigger the pull request, the more of that jumping there is.

detangled orders the change by what uses what instead: each piece comes after the pieces
it depends on, so what you're reading builds on what you've already read.

For example, [drizzle-orm#6787](https://github.com/drizzle-team/drizzle-orm/pull/6787) adds
one helper, `matchMigrationRows`, and calls it from seven migration files. GitHub lists the
files by where they live, so you read all seven callers before you reach the helper.
detangled shows the helper first, then its callers.

The [demo](https://detangled.dev/map) has ten merged pull requests from Drizzle, tRPC, hono,
Vitest, TanStack Query, React Router, Django, Click, Transformers and Zod, analysed ahead of
time. Nothing to install to try it.

## No AI. Just static analysis.

detangled parses each file (with the TypeScript compiler API, or tree-sitter for Python),
finds the declarations a diff touches, and resolves what each one refers to through imports,
re-exports and `tsconfig` paths. There is no model anywhere in it.

- **The same answer every time.** The same diff always gives the same graph and the same
  order.
- **Every edge is in the code.** Each link is a name your code uses, resolved to the
  declaration it means.
- **No key, no account, no bill.** A local diff is analysed offline; only opening a GitHub
  PR goes through the GitHub CLI.

## Install

Node.js 20 or later.

```sh
npm install -g detangled
```

```sh
detangled                    # this branch against its merge-base with main
detangled main..feature      # any range; -w for uncommitted changes
detangled <pull request URL> # a GitHub PR, with no clone needed
detangled -p | less -R       # the diff itself, sliced per declaration, in reading order
detangled -f html > pr.html  # one self-contained page: graph, stats, reading order
detangled --open             # explore it in the graph viewer
detangled app                # the viewer on its own: open any GitHub PR by its URL
```

In the terminal it looks like this:

```
$ detangled bf6e60a~1..bf6e60a     # in a clone of pmndrs/zustand; output trimmed
detangled  bf6e60a~1..bf6e60a (e33b194..bf6e60a) · 25 changes in 3 files · 23 dependencies

   1  type Join                   src/middleware/devtools.ts:83-85    +3
   2  type NextPrefix             src/middleware/devtools.ts:87-89    +3
   3  type FunctionPaths          src/middleware/devtools.ts:91-101   +11  ← 1 Join; 2 NextPrefix
   4  type ActionCreators         src/middleware/devtools.ts:103-110  +8   ← 3 FunctionPaths
   5  interface DevtoolsOptions   src/middleware/devtools.ts:126-134  +4 -1  ← 4 ActionCreators
  ...
graph: 25 nodes · 23 edges · 6 isolated · longest chain 6
```

It also prints JSON, Graphviz or Mermaid. The [package README](packages/detangled/README.md)
covers every option and how the analysis works.

## The viewer

`detangled --open` and `detangled app` serve a viewer: the whole change on one scrolling
page, beside a map of your pull requests that follows your place as you read.

<a href="https://detangled.dev/map#g/pr-honojs-hono-5693"><img src="https://assets.detangled.dev/landing/pr-1f51ab1c52.jpg" alt="The summary of hono pull request 5693: 512 lines added and 82 removed, 38 changes and 52 dependencies, the first of those changes in reading order, and the pull request drawn as colored regions on the map." /></a>

- Five reading orders: bottom up (the default), top down, by file, smallest or largest
  first.
- Tests after the code, or each test beside the code it exercises.
- Every diff syntax-highlighted and sliced to the declaration it belongs to.
- Search across every graph and every declaration.
- `detangled app` lists your pull requests and those waiting for your review through the
  GitHub CLI (`gh`), and opens any other by URL, private repositories included.

## Languages and limits

- **TypeScript and JavaScript** (`.ts .tsx .js .jsx .mts .cts`), parsed with the
  TypeScript compiler API.
- **Python** (`.py .pyi`), parsed with tree-sitter.
- Other files are listed, unordered, at the end.

Edges are syntactic, found without a type checker: calls through object properties,
dependency injection and dynamic dispatch are invisible. The package README lists the
[known limits](packages/detangled/README.md#known-limits).

## Private by design

The viewer runs on `127.0.0.1` and fetches nothing from any other host: fonts, the syntax
highlighter and its grammars are all bundled. Graphs stay on your machine in the CLI's
library (`~/.local/share/detangled/library`), and the browser keeps nothing.
The server answers only the page it served. Its token is minted per launch and written
into that page.

## This repository

| Path | What it is |
| --- | --- |
| [`packages/detangled`](packages/detangled) | The CLI, published to npm as `detangled`: analysis, output formats and the local server |
| [`app`](app) | The graph viewer the CLI serves, and the website (landing page and demo) built from it |

See [CONTRIBUTING.md](CONTRIBUTING.md) to build and test it. Bug reports and ideas are
welcome in [issues](https://github.com/kikkupico/detangled-code/issues).

## License

[MIT](LICENSE)
