# Contributing

Thanks for helping. Issues and pull requests are welcome. For anything larger than a fix,
open an issue first, so we can agree on the shape before you write it.

## Layout

- `packages/detangled`: the CLI (TypeScript, Node.js 20+). `src/analyze.ts` turns a range
  into changed declarations, `src/languages/` holds the TypeScript and Python readers,
  `src/graph.ts` orders them, `src/render.ts`, `src/html.ts` and `src/detangled.ts` write
  the output formats, and `src/serve.ts` with `src/api.ts` is the local server for the viewer.
- `app`: the graph viewer (React, Vite). The CLI serves its build from `app/dist`. The same
  app also builds the website in `--mode site`.

## Build and test

```sh
# the CLI
cd packages/detangled
npm install
npm test                  # builds, then runs node:test against throwaway git repos
npm link                  # optional: puts your build of `detangled` on your PATH

# the viewer
cd app
npm install
npm run lint
npm run build             # → app/dist, where the CLI looks for it
npx playwright install chromium   # once
npm run test:e2e          # the viewer, against Vite's dev server with the API mocked
npm run test:e2e:site     # the website build: landing page, demo map, 404
```

CI runs all of these on every pull request.

## Ground rules

- **The viewer never makes a request to another host.** It shows private code. Bundle
  fonts and grammars and don't add analytics or CDNs. `app/e2e/smoke.test.ts` and
  `app/site-e2e/site.test.ts` check this.
- **The local server stays locked to its own page.** Every `/api/` call needs the
  per-launch token, and the server answers only to its own host name. See `src/serve.ts`.
- **Analysis is syntactic.** A new resolution rule should come with a test in
  `packages/detangled/test/` that builds the repository it needs.

## The website and its demo

The website (landing page at `/`, demo viewer at `/map`) is `app` built with
`--mode site`, as a Cloudflare Worker with static assets (`detangled-site`).

It deploys itself: the Worker is connected to this repository with Workers Builds, and
every push to `main` that changes something under `app/` runs `npm run lint`, then
`npm run deploy:site`, in `app/`. It doesn't wait for GitHub's CI, so run the checks
before pushing. Build logs are in the Cloudflare dashboard, under the Worker's Builds tab.

To work on it locally, or to deploy by hand:

```sh
cd app
npm run preview:site      # build, then serve it locally in the Workers runtime
npm run build:site        # cf build --mode site: no credentials needed
npm run deploy:site       # cf deploy --mode site: needs `cf auth login` or CLOUDFLARE_API_TOKEN
```

The landing page's screenshots aren't in the repo: they live in the R2 bucket
`detangled-site-assets`, served at `assets.detangled.dev`. After a visible change to the
viewer, recapture and upload them, then commit the updated `app/src/landing/shots.json`:

```sh
cd app
node scripts/landing-shots.mjs   # needs `cf auth login`
```

The demo's pull requests come from `packages/detangled/src/showcase.ts`. After changing
that list, or the analysis, regenerate the bundled graphs and commit them:

```sh
cd packages/detangled
npm run showcase          # writes app/src/demo/
```

## Releasing the CLI

```sh
cd packages/detangled
npm run showcase          # if the analysis changed: the package carries the demo's graphs
npm version <patch|minor|major>
```

Merging that to `main` releases it. Once CI passes, its `release` job publishes the tarball CI
tested to npm, tags the commit and writes a GitHub release. Merges that leave the version alone
publish nothing. npm accepts it as a trusted publisher, set in the package's settings on
npmjs.com for this repository and `ci.yml`: renaming that file means setting it again.

To check the tarball yourself, run `npm pack`: it must contain `viewer/index.html` and `showcase/`.
