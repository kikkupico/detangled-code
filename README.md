<p align="center"><img src="app/public/logo.svg" alt="detangled" width="320" /></p>

<p align="center"><b>Review a pull request in dependency order.</b></p>

A diff lists files by path, but a change doesn't happen that way. **detangled** breaks
a pull request into the declarations it changes (functions, classes, members, types,
variables, test blocks), links each one to what it uses, and orders them topologically: you
meet a type before the function that takes it, and a helper beside its caller.

Read the order in the terminal, as one self-contained HTML page, or in the graph viewer: a
map of your pull requests that you can search, read and zoom from a whole PR down to a
single hunk.

**[Try the demo](https://detangled.dev/map)**: ten merged pull requests from Drizzle,
tRPC, hono, Vitest, TanStack Query, React Router, Django, Click, Transformers and Zod,
analysed ahead of time.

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

`detangled app` lists your pull requests and those waiting for your review through the
GitHub CLI (`gh`), and opens any other by URL, private repositories included.

It reads TypeScript and JavaScript (with the TypeScript compiler API) and Python (with
tree-sitter). Edges are syntactic, found without a type checker; the
[package README](packages/detangled/README.md) covers every option, how the analysis works
and its known limits.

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

See [CONTRIBUTING.md](CONTRIBUTING.md) to build and test it.

## License

[MIT](LICENSE)
