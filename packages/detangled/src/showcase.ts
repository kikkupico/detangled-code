// Pull requests from open-source libraries that read well as graphs: connected, a
// handful of files, and a real dependency chain to follow. Each range is pinned (the
// merge-base GitHub diffs against, and the head that merged), so the showcase needs no
// `gh` login and never drifts.
import type { PrPin } from './github.js';

export const SHOWCASE: readonly PrPin[] = [
  {
    repo: "honojs/hono",
    number: 5693,
    title: "feat(handler): add `hono/handler` and `composeHandlers()`",
    url: "https://github.com/honojs/hono/pull/5693",
    base: "9283c1559bad01fb71e68516029b264e0bcc6c8b",
    head: "08c35ced5ae85062782c77228053bf3e7b587c23",
  },
  {
    repo: "pmndrs/jotai",
    number: 3351,
    title: "[v3] useAtomValueRaw & useAtomValueRawSync",
    url: "https://github.com/pmndrs/jotai/pull/3351",
    base: "7f6083bf37f46712f2261f422ffdbcbe6952fd6e",
    head: "a5be8a852f88dcbbb545bf5fec1b6f0d920e3f19",
  },
  {
    repo: "trpc/trpc",
    number: 8236,
    title: "feat(client): take a per-call retry function in `context.retry`",
    url: "https://github.com/trpc/trpc/pull/8236",
    base: "8ec0609ed36471d9613cb182dd165f5202397057",
    head: "d3cd3bb3ea671dc6938ad92f381627ac195f5edc",
  },
  {
    repo: "unjs/h3",
    number: 1608,
    title: "fix: keep middleware-staged headers out of handler-level caches",
    url: "https://github.com/h3js/h3/pull/1608",
    base: "31062a07254e61a2826bd87b0a7ed63fe89ff283",
    head: "3ac560a4578078f43a826789ef5ad4168fdae945",
  },
  {
    repo: "TanStack/query",
    number: 12770,
    title: "perf(query-core): simplify infinite fetch setup",
    url: "https://github.com/TanStack/query/pull/12770",
    base: "c1572a4bc92b58ef5843c54bc9fd098f5041f423",
    head: "e53daf70ffece32a9d0b4ab27483da22e8312714",
  },
  {
    repo: "vitest-dev/vitest",
    number: 12233,
    title: "perf(pool): prewarm test file imports while the worker starts",
    url: "https://github.com/vitest-dev/vitest/pull/12233",
    base: "1c01d047866344df755e7d0f870e6e7600936d41",
    head: "7e312f7fcc2bf8b1e4bc4b54a6f3e13919b917fc",
  },
  {
    repo: "drizzle-team/drizzle-orm",
    number: 6787,
    title: "Match migration rows by hash first when adding names to the migrations table",
    url: "https://github.com/drizzle-team/drizzle-orm/pull/6787",
    base: "440f0a2d79824dade2ca5806049e1b54adf5d785",
    head: "6ea47a2fca673c881b11c95820babe811076fccc",
  },
  {
    repo: "colinhacks/zod",
    number: 6772,
    title: "fix(v4): report an issue every union option shares once, beside the union",
    url: "https://github.com/colinhacks/zod/pull/6772",
    base: "2a343ed2a4ffbea73fb83862ee1e317662292481",
    head: "8fe17ca883dbfaba4db944bff46bd82a99cd4d6f",
  },
  {
    repo: "pallets/flask",
    number: 5818,
    title: "pass context through dispatch methods",
    url: "https://github.com/pallets/flask/pull/5818",
    base: "adf363679da2d9a5ddc564bb2da563c7ca083916",
    head: "6a64969009bf1898bd302e6a9633f71942523f7f",
  },
  {
    repo: "pallets/click",
    number: 3877,
    title: "Add `Parameter.spec` and deprecate `human_readable_name`",
    url: "https://github.com/pallets/click/pull/3877",
    base: "06b2a678741131fd577ce170e23e5ca0aeba0309",
    head: "9f0bcdf0d868edfc71435cd0aac2dcc08cf94828",
  },
];
