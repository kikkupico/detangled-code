// The website's build: the landing page and the demo viewer, as static assets.
//
//   npx cf build --mode site     build into .cloudflare/output (no credentials needed)
//   npm run deploy:pages         build, then upload the assets to the Pages project
//                                "detangled" (detangled.pages.dev)
//
// Always pass `--mode site`: without it Vite builds the CLI's viewer, which has no landing
// page and no demo graphs (vite.config.ts). The asset settings below are what `cf deploy`
// and the local preview (`npm run preview:site`) use; Pages serves map.html at /map and
// 404.html for unknown paths on its own.
import type { CloudflareConfig } from "cf/config";

export default {
  worker: {
    // Not "detangled": that name is the Worker serving the current detangled site, with
    // its own storage, auth and billing. Deploying this config under it would replace it.
    name: "detangled-site",
    compatibilityDate: "2026-12-08",
    observability: { enabled: true },
    assets: {
      // /map is map.html, / is index.html. Anything else that isn't a file is a 404,
      // not the app: the viewer lives at /map alone.
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "404-page",
    },
    // Cutover: when this replaces the current site, add its domain here, e.g.
    //   domains: ["detangled.com"],
    // and deploy. A custom domain moves to the Worker that claims it, so the old Worker
    // stops serving that domain then, and not before.
  },
} satisfies CloudflareConfig;
