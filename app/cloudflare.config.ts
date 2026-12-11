// The website: the landing page and the demo viewer, as an assets-only Worker.
//
// Deployed by Workers Builds on every push to main that changes app/ (it runs
// `npm run lint`, then `npm run deploy:site`); see CONTRIBUTING.md. By hand:
//
//   npx cf build --mode site     build into .cloudflare/output (no credentials needed)
//   npx cf deploy --mode site    build and deploy
//
// Always pass `--mode site`: without it Vite builds the CLI's viewer, which has no landing
// page and no demo graphs (vite.config.ts).
import type { CloudflareConfig } from "cf/config";

export default {
  worker: {
    // Not "detangled", the old product's Worker, which was deleted in the move to
    // detangled.dev. Renaming this one would create a second Worker, not move it.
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
