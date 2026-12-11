// The website: the landing page and the demo viewer, as an assets-only Worker.
//
//   npx cf build --mode site     build into .cloudflare/output (no credentials needed)
//   npx cf deploy --mode site    build and deploy
//
// Always pass `--mode site`: without it Vite builds the CLI's viewer, which has no landing
// page and no demo graphs (vite.config.ts).
import type { CloudflareConfig } from "cf/config";

export default {
  worker: {
    // Not "detangled": that name is the old product's Worker, kept (off the domain) with
    // its storage, auth and billing. Deploying this config under it would replace it.
    name: "detangled-site",
    compatibilityDate: "2026-12-08",
    observability: { enabled: true },
    assets: {
      // /map is map.html, / is index.html. Anything else that isn't a file is a 404,
      // not the app: the viewer lives at /map alone.
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "404-page",
    },
    domains: ["detangled.dev"],
  },
} satisfies CloudflareConfig;
