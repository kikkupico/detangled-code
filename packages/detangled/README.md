# detangled

Review a pull request in dependency order. `detangled` breaks a diff into changed
declarations (functions, classes, class members, types, variables, test blocks),
links them when one uses a name another declares, and prints them topologically:
what you need to understand comes before what uses it.

```
$ detangled bf6e60a~1..bf6e60a     # in a clone of pmndrs/zustand; output trimmed
detangled  bf6e60a~1..bf6e60a (e33b194..bf6e60a) · 25 changes in 3 files · 23 dependencies

   1  type Join                                     src/middleware/devtools.ts:83-85  +3
   2  type NextPrefix                               src/middleware/devtools.ts:87-89  +3
   3  type FunctionPaths                            src/middleware/devtools.ts:91-101  +11  ← 1 Join; 2 NextPrefix
   4  type ActionCreators                           src/middleware/devtools.ts:103-110  +8  ← 3 FunctionPaths
   5  interface DevtoolsOptions                     src/middleware/devtools.ts:126-134  +4 -1  ← 4 ActionCreators
   6  type Devtools                                 src/middleware/devtools.ts:136-144  +1 -1  ← 5 DevtoolsOptions
   7  type ActionCreatorObject                      src/middleware/devtools.ts:113-117  +5
  ...
  19  function devtoolsImpl                         src/middleware/devtools.ts:237-561  +118 -43  ← 8 extractConnectionInformation; 16 getActionCreatorObjects; 18 parseDropdownArgs
  ...
  21  it("rehydrates persist with a synchronous s…  tests/devtools.test.tsx:248-267  +19
  ...

graph: 25 nodes · 23 edges · 6 isolated · longest chain 6
```

## Install and run

```sh
npm install -g detangled      # Node.js 20 or later; the graph viewer comes with it
```

From a clone of this repository instead:

```sh
npm install
npm run build
npm link            # puts `detangled` on your PATH; or run node dist/src/cli.js
(cd ../../app && npm install && npm run build)   # the graph viewer, for --open
```

```sh
detangled                       # HEAD vs its merge-base with origin/main, main or master
detangled main..feature         # explicit range (A...B uses the merge-base)
detangled HEAD~3                # HEAD~3..HEAD
detangled -w                    # uncommitted changes vs HEAD, untracked files included
detangled https://github.com/honojs/hono/pull/5693   # a pull request, from anywhere
detangled -p | less -R          # the diff itself, sliced per declaration, in reading order
detangled -f json               # machine-readable order, dependencies and stats
detangled -f dot | dot -Tsvg > pr.svg
detangled -f mermaid            # paste into a GitHub comment
detangled -f html > pr.html     # one self-contained page: graph, stats, reading order with diffs
detangled -C path/to/repo ...
detangled --open                # explore it in the graph viewer
detangled --open main..a main..b  # one place on the map per range (or pull request URL)
detangled app                   # the viewer on its own: open GitHub pull requests in it
detangled app --host 0.0.0.0    # ... reachable from your other devices, after pairing
```

### The graph viewer

`--open` turns each range into a Detangled graph (folders and files as groups, changed
declarations as nodes, dependencies as edges, each node holding its slice of the diff,
syntax-highlighted, readable in five orders: bottom up (the default, as the terminal prints it), top down, by file,
smallest change first and largest first) and serves the viewer from `app/dist` on `127.0.0.1` until you press
Ctrl-C. The server answers only to its own host name, and the page fetches nothing from
anywhere else: fonts, the highlighter and its grammars are all bundled. The browser keeps
nothing: every graph opened (ranges from `--open`, pull requests opened in the viewer) is
saved in the CLI's library, `$XDG_DATA_HOME/detangled/library` (by default
`~/.local/share/detangled/library`, or `DETANGLED_LIBRARY`), and the viewer reads the whole
library on each load, so `detangled app` shows everything opened before. Each `--open` run
replaces the ranges an earlier one saved, unless none of its own has any changes; pull requests stay.

The map's drawer removes a graph from the library, with an undo. A graph nobody has opened
for 90 days leaves by itself the next time the viewer starts: `DETANGLED_KEEP_DAYS` sets
another number, and 0 keeps everything. Removing one of the showcase keeps it off the map
until you open it again by its URL.

The viewer uses port 4477, so its URL stays the same; if the port is taken it stops rather than
moving to another. `--port` picks a different port, `--no-browser` prints the URL instead
of opening it, and `DETANGLED_VIEWER` points at a viewer build somewhere else.

### Pull requests

`detangled app` needs no repository. It opens the viewer's map with the showcase on it, one
place per pull request, and more can be added from the map itself:

- **Showcase**: merged PRs from open-source projects (tRPC, the GitHub CLI,
  docs.rs, Mockito, Click, haskell-language-server, TanStack Query, Transformers). Their
  ranges are pinned in `src/showcase.ts`, and their graphs come with the package, so they
  open at once, without a GitHub login.
- **Yours** and **waiting for your review**: listed in the map's drawer, through
  `gh search prs` with your `gh` login.
- **Any PR**: paste its URL, or `owner/name#123`, into the map's search box.

`detangled <URL>` reads the same pull requests in the terminal, in any format, and
`detangled --open <URL>` opens one in the viewer.

Opening a PR asks `gh` for its merge-base (for a merged PR, against the base as it was
when it merged), fetches just those two commits into `~/.cache/detangled/repos/<owner>/<name>`
(git borrows `gh` as a credential helper, so private repositories work), analyses them like
a local range, and caches the graph under `~/.cache/detangled/graphs`. Set `DETANGLED_CACHE`
to keep it elsewhere. What goes unused there for 30 days is deleted; it can all be fetched
again.

The server runs git and gh with your credentials, so its API answers only the page it
served: each launch mints a token, writes it into that page, and refuses any `/api/`
request without it or from another origin.

### From another device

```sh
detangled app --host 0.0.0.0
```

listens on every interface and prints a link per network address, each carrying a pairing
key. Opening one sets a cookie and drops the key from the address bar; a browser that
hasn't opened one gets nothing, not even the page. Anyone holding a link can use your `gh`
login through the server, so send them only to your own devices. Every
paired browser shows the same library, this machine's. `--host` also works with `--open`.

## How it works

1. `git diff -U0 -M` gives minimal hunks; full before/after files come from `git cat-file`
   (or disk for `-w`). With `-w`, files git neither tracks nor ignores count as added
   (`--no-untracked` leaves them out); your index is not touched.
2. Each file is parsed, with no type checking: TypeScript and JavaScript
   (`.ts .tsx .js .jsx`
   and their `.m`/`.c` forms) with the TypeScript compiler API, Python, Go, Java, Rust, Haskell,
   Clojure and SQL migrations with tree-sitter. Every changed line maps to the innermost declaration containing it.
   Members of a class are separate nodes only when the class exists on both sides; a new
   or deleted class is one node. `describe`/`it`/`test` blocks count as declarations.
3. References on changed lines are resolved through the file's imports, relative paths,
   namespace imports (`ns.fn`), `Class.static` and `this.member` (`self.member`).
   - A name bound closer in (a parameter, a local, a type parameter) is not taken for the
     top-level one it hides.
   - TypeScript: barrel re-exports (`export * from`); `paths`/`baseUrl` of the nearest
     `tsconfig.json` or `jsconfig.json`, what it `extends` included, then of those above it;
     `#imports`; and packages of the same npm, Yarn, Bun or pnpm workspace by name. A
     package's `exports` often name files a build writes, which git doesn't have: `dist/a.js`
     is then taken to come from `src/a` or `a`.
   - Python: relative imports (`from ..a import b`); absolute ones from the root of the
     importing file's package, the repo root or `src/`; names a package's `__init__.py`
     imports; `from pkg import module` then `module.fn()`; `import a.b as m`. Declarations
     under a top-level `if`/`try` (`if TYPE_CHECKING:`) count, and so do imports inside a
     function, for that function.
4. Cycles are collapsed with Tarjan's algorithm, then a depth-first walk orders the rest,
   each declaration right after what it uses, so a helper sits beside its caller.
   Ties: types/interfaces/enums first, tests last, then file order, then line.
5. Non-code and binary files are listed at the end, unordered.

`-f html` writes one page with no network requests: a layered dependency graph (click a
node to jump to its diff), the graph stats, and the reading order with each declaration's
slice of the diff. It follows the system light or dark theme.

The footer reports graph shape: nodes, edges, isolated nodes, longest chain, cycles.
Mostly isolated means the order adds little for that PR.

## Known limits

- Edges are syntactic. Calls through object properties (`obj.method()`), dependency injection,
  config, SQL (but for the tables a migration in the diff changes), reflection and dynamic dispatch are invisible.
- Installed packages (`node_modules`) are not followed. Which of a tsconfig's project
  references a file belongs to is not worked out: the ones beside it are all read. A
  workspace package whose sources are laid out in a way its `exports` don't hint at is not
  found.
- Python: installed packages and the standard library are not followed, nor are
  `pyproject.toml` source roots other than `src/`. `import a.b` then `a.b.fn()` is not
  resolved (alias it, or use `from a.b import fn`). `getattr`, monkey-patching and other
  runtime attributes are invisible.
- `--patch` output is for reading; its slice headers are not `git apply`-able.

## Development

```sh
npm test            # builds, then runs node:test against throwaway git repos
npm run showcase    # re-analyses the showcase into app/src/demo/, for the website's demo
npm pack            # the tarball, with the viewer built and bundled into viewer/
```

## License

[MIT](LICENSE)
