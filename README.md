<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="app/public/logo-dark.svg" />
    <img src="app/public/logo.svg" alt="detangled" width="320" />
  </picture>
</p>

<p align="center"><b>Read a pull request as a graph, not a file tree.</b></p>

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

Code is a graph of declarations that use each other. The file tree is only where they're
stored. **detangled** shows a pull request as that graph: the declarations it changes
(functions, classes, members, types, variables, test blocks), each linked to what it uses.
It finds those links by parsing the code, not by asking a model.

<a href="https://detangled.dev/map#g/pr-trpc-trpc-8236/n6_retrylink"><img src="https://assets.detangled.dev/landing/node-18ef79cfc5.jpg" alt="The detangled viewer on tRPC pull request 8236: the function retryLink with the two types it uses and its diff, beside a map of the change with edges from retryLink to what it uses and what uses it." /></a>

**[Try the demo](https://detangled.dev/map)**: eight merged pull requests from tRPC,
the GitHub CLI, docs.rs, Mockito, Click, haskell-language-server, TanStack Query and
Transformers, analysed ahead of time. Nothing to install.

## What the graph gives you

### Different orders to read in

Code review tools show a pull request file by file, sorted by path. That order says
nothing about the change itself, so you often read code that uses something before you've
seen the thing it uses, and have to hold it in your head or jump around to make sense of it.
The bigger the pull request, the more of that jumping there is.

A graph can be walked in whatever order suits the review. The default goes bottom up:
each declaration after the ones it depends on, so what you're reading builds on what you've
already read. You meet a type before the function that takes it, a helper beside its
caller, and the tests last.

For example, [drizzle-orm#6787](https://github.com/drizzle-team/drizzle-orm/pull/6787) adds
one helper, `matchMigrationRows`, and calls it from seven migration files. GitHub lists the
files by where they live, so you read all seven callers before you reach the helper.
detangled shows the helper first, then its callers.

Top down reverses it, each declaration before what it uses, for the big picture first:
the callers, then what they rely on. You can also read by file, or smallest or largest
change first, and put each test beside the code it exercises instead of at the end.

### A map you can see

The viewer draws the graph as a map. A pull request is a region, its folders and files are
regions inside it, and each declaration is a point, with lines to what it uses and what
uses it. The shape of a change shows at a glance: what it touches, where the work is, what
hangs together. The whole change scrolls beside it as one page, and the map follows your
place as you read.

<a href="https://detangled.dev/map#g/pr-tanstack-query-12657"><img src="https://assets.detangled.dev/landing/pr-bc712808d4.jpg" alt="TanStack Query pull request 12657 in the viewer: its summary (11 changes, 2 other files, 18 dependencies) and its changes in reading order, beside the map, where each changed declaration, such as ProjectionFailure, QueryObserver.createResult and the tests, sits in its folder's region, linked by lines to what it uses." /></a>

Every pull request you open becomes a place on the same map. Search finds any graph or any
declaration by name, and `detangled app` lists your pull requests and those waiting for
your review through the GitHub CLI (`gh`), private repositories included.

### Each change with its context

Each diff is sliced to the declaration it belongs to and syntax-highlighted, with what that
declaration uses and what uses it one click away. You review a function together with the
types it takes and the code that calls it, not a hunk cut out of a file.

### What uses it outside the change

Each changed declaration lists the unchanged code that uses it, with the lines themselves: other
code first, then code that only names a changed type, then tests. Something deleted that is still
named elsewhere is marked. The search is static like the rest, so "No uses found" is not proof
that there are none.

On the map, the button with the circles draws the same thing as rings around the graph: the code
that uses the change, then the code that uses that, three steps out and fainter each time. Each
ring stands for the whole codebase, in grey. The coloured sectors, one for each folder, are the
share of its code files that the change reaches at that step, tests left out. Pick a change to see
only its own way outwards, or a folder to read its lines.

## No AI. Just static analysis.

detangled parses each file (with the TypeScript compiler API, or tree-sitter for other languages),
finds the declarations a diff touches, and resolves what each one refers to through imports,
re-exports and `tsconfig` paths. There is no model anywhere in it.

- **The same answer every time.** The same diff always gives the same graph and the same
  order.
- **Every edge is in the code.** Each link is a name your code uses, resolved to the
  declaration it means.
- **No key, no account, no bill.** A local diff is analysed offline (after a first
  [grammar download](#languages-and-limits) for Rust or Haskell); only opening a GitHub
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

The same graph also prints as JSON, Graphviz or Mermaid. The
[package README](packages/detangled/README.md) covers every option and how the analysis
works.

## Languages and limits

- **TypeScript and JavaScript** (`.ts .tsx .js .jsx .mts .cts .mjs .cjs`), parsed with the
  TypeScript compiler API.
- **Python** (`.py .pyi`), parsed with tree-sitter.
- **Java** (`.java`), parsed with tree-sitter. Inherited members and overrides are followed
  through the repo's own classes.
- **SQL migrations** (`.sql` under a folder named for migrations). Each table a migration creates
  or alters is a change, and code whose SQL or query builder names that table is linked to it.
  Tables reached only through an ORM's own models aren't.
- **Go** (`.go`), parsed with tree-sitter. Interfaces a type satisfies without saying so
  are not linked.
- **Rust** (`.rs`), **Haskell** (`.hs`) and **Clojure** (`.clj .cljs .cljc .bb`), all early.
- The tree-sitter grammars for Rust (1.1 MB) and Haskell (3.8 MB) are downloaded from
  unpkg.com the first time a diff has that language in it, checked against a fixed checksum
  and kept in the cache.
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
