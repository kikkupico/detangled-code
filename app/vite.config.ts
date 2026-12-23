import { readFileSync } from 'node:fs'
import { defineConfig, type Plugin, type UserConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { SHOWCASE, type ShowcasePr } from './src/demo/showcase'
import SHOTS from './src/landing/shots.json'

/** Where the landing page points for the source, the README and issues. */
const REPO_URL = 'https://github.com/kikkupico/detangled-code'

// Two builds of one app.
//
// The viewer (the default): a static SPA served by `detangled --open` and `detangled app`
// (packages/detangled/src/serve.ts), which finds it at app/dist. No server of its own, and
// nothing fetched from anywhere but the origin it was served from.
//
// The website (`--mode site`, which is what `cf build --mode site` and
// `cf deploy --mode site` run): the landing page at / and, at /map, the viewer with the
// showcase pull requests as one data file, /demo/graphs.json (see demoData below). It deploys as an assets-only
// Worker through the Cloudflare Vite plugin; see cloudflare.config.ts.
export default defineConfig(async ({ mode }): Promise<UserConfig> => {
  // The one file the viewer shares with the CLI (src/pr.ts) is outside this directory.
  const server = { fs: { allow: ['.', '../packages/detangled/src'] } }
  if (mode !== 'site') {
    return {
      plugins: [react()],
      server,
      base: '/',
      appType: 'spa',
      build: { outDir: 'dist', emptyOutDir: true },
    }
  }
  // Loaded only here, so the CLI's viewer builds without any Cloudflare tooling.
  const { cloudflare } = await import('@cloudflare/vite-plugin')
  return {
    plugins: [react(), cloudflare(), siteLayout(), demoData()],
    server,
    base: '/',
    appType: 'mpa',
    build: {
      emptyOutDir: true,
      rollupOptions: { input: { landing: 'landing.html', map: 'index.html', notFound: '404.html' } },
    },
  }
})

/** The website serves the landing page at / and the viewer at /map (which App.tsx insists
 *  on), so the two pages swap names on the way out: landing.html becomes index.html, and
 *  the viewer's index.html becomes map.html, which static assets serve at /map with no
 *  redirect. The landing page's showcase list is written into its HTML here, from the
 *  same list the demo map loads, so it needs no script to show. */
/** The showcase as one JSON data file the demo fetches at startup (src/demoSource.ts):
 *  `[{ id, title, yaml }]` in showcase order, built from src/demo/graphs/*.yaml. Served
 *  from memory in dev, emitted as an asset in the build. */
const DEMO_DATA = 'demo/graphs.json'

function demoData(): Plugin {
  const json = () => JSON.stringify(SHOWCASE.map((pr) => ({
    id: pr.id,
    title: pr.graphTitle,
    yaml: readFileSync(new URL(`./src/demo/graphs/${pr.id}.yaml`, import.meta.url), 'utf8'),
  })))
  return {
    name: 'detangled-demo-data',
    configureServer(server) {
      server.middlewares.use(`/${DEMO_DATA}`, (_req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.end(json())
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: DEMO_DATA, source: json() })
    },
  }
}

function siteLayout(): Plugin {
  const rename: Record<string, string> = { 'index.html': 'map.html', 'landing.html': 'index.html' }
  return {
    name: 'detangled-site-layout',
    enforce: 'post',
    transformIndexHtml(html) {
      return html
        .replaceAll('%REPO_URL%', REPO_URL)
        // The landing page's screenshots live in R2 (scripts/landing-shots.mjs), not the repo.
        .replace(/%SHOT_(\w+)%/g, (_, name: string) => SHOTS[name as keyof typeof SHOTS] ?? '')
        .replace('<!--showcase-->', SHOWCASE.map(showcaseCard).join(''))
    },
    generateBundle(_options, bundle) {
      const moved = Object.entries(rename).flatMap(([from, to]) => {
        const file = bundle[from]
        if (!file) return []
        delete bundle[from]
        file.fileName = to
        return [file]
      })
      for (const file of moved) bundle[file.fileName] = file
    },
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** One pull request on the landing page: the card opens it on the demo map. */
function showcaseCard(pr: ShowcasePr): string {
  const title = escapeHtml(pr.title).replace(/`([^`]+)`/g, '<code>$1</code>')
  const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
  return `
          <li>
            <a class="pr" href="/map#g/${encodeURIComponent(pr.id)}">
              <span class="pr-head"><span class="pr-repo">${escapeHtml(pr.repo)}#${pr.number}</span> <span class="pr-lang">${escapeHtml(pr.languages)}</span></span>
              <span class="pr-title">${title}</span>
              <span class="pr-about">${escapeHtml(pr.about)}</span>
              <span class="pr-stats">${count(pr.changes, 'change')} · ${count(pr.files, 'file')} · ${count(pr.dependencies, 'dependency', 'dependencies')}</span>
            </a>
            <a class="pr-source" href="${escapeHtml(pr.url)}">On GitHub</a>
          </li>`
}
