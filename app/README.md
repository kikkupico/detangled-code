# detangled viewer

The graph viewer `detangled` serves: a static React app with one view, the **map**
(`/map`, `/map#g/<graph>[/<node>]`). Every graph is a place on it, with search, tours and
a reading panel. The graphs come from the CLI through `/api/local/graphs`, or from pull
requests: paste a PR URL into the search box, or pick one of your own from the drawer, and
the server fetches and analyses it (`POST /api/prs/graph`); the graph is then saved on the
device like any other.

Graphs live in this origin's `localStorage`, which is why `detangled` always serves on
127.0.0.1:4477. Every `/api/` call carries the token the server writes into the page
(`<meta name="detangled-token">`, read by `src/api.ts`); under `npm run dev` there is no
token and so no API.

Code fences are syntax-highlighted by Shiki (JavaScript regex engine, lazy-loaded
grammars); diff fences written as ```` ```diff path/to/file.ts ```` are highlighted with
that file's grammar, each side of a hunk on its own.

```sh
npm install
npm run build      # tsc -b && vite build → dist/, where detangled --open looks
npm run dev        # Vite on its own: no /api/local/graphs, so no graphs
npm run test:e2e   # Playwright on :5317; the API is mocked the way the CLI serves it
npm run lint
```

The page must never make a request to another host — it shows private code.
`e2e/smoke.test.ts` checks this.

## The website

The same app builds the public site in `--mode site` (`vite.config.ts`):

- `/` is `landing.html`, with the showcase list written in at build time
- `/map` is the viewer with the showcase pull requests bundled (`src/demoSource.ts`,
  `src/demo/`). With no server behind it, the paste-a-PR box and the `gh` lists stay hidden,
  and the drawer points visitors to the CLI.
- `404.html` is served for anything else.

It's hosted on Cloudflare Pages, in the project `detangled` (https://detangled.pages.dev).
`cf build` makes it (`cloudflare.config.ts`). `cf` can't upload to Pages yet, so Wrangler
does that through `npx`. Always pass `--mode site`, because without it Vite builds the
CLI's viewer:

```sh
npm run preview:site    # build and serve locally in the Workers runtime
npm run build:site      # cf build --mode site → .cloudflare/output
npm run deploy:pages    # build, then wrangler pages deploy to detangled.pages.dev
npm run test:e2e:site   # Playwright against the built site
```

`npm run showcase` in `packages/detangled` regenerates `src/demo/`.

