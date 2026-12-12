// The pull requests the website's demo and `detangled app` open onto. Each range is pinned
// (the merge-base GitHub diffs against, and the head that merged), so the showcase needs no
// `gh` login and never drifts. They span different kinds of project, so most visitors find
// one close to their own work:
//
// - Seven read especially well in dependency order: connected, a real chain to follow, and
//   uses that GitHub's file order shows before what they use.
// - Three are harder, and show detangled on changes that don't fit it as neatly. None is
//   huge: the pull requests that are go in STRESS.md, to measure detangled against.
import type { PrPin } from './github.js';

export const SHOWCASE: readonly PrPin[] = [
  // Databases: file order shows seven callers before the helper they share.
  {
    repo: "drizzle-team/drizzle-orm",
    number: 6787,
    title: "Match migration rows by hash first when adding names to the migrations table",
    url: "https://github.com/drizzle-team/drizzle-orm/pull/6787",
    base: "440f0a2d79824dade2ca5806049e1b54adf5d785",
    head: "6ea47a2fca673c881b11c95820babe811076fccc",
  },
  // Typed APIs: the retry types, then the link that takes them, then the client that
  // passes them through.
  {
    repo: "trpc/trpc",
    number: 8236,
    title: "feat(client): take a per-call retry function in `context.retry`",
    url: "https://github.com/trpc/trpc/pull/8236",
    base: "8ec0609ed36471d9613cb182dd165f5202397057",
    head: "d3cd3bb3ea671dc6938ad92f381627ac195f5edc",
  },
  // Web servers: a new handler module and the router, context and tests built on it.
  {
    repo: "honojs/hono",
    number: 5693,
    title: "feat(handler): add `hono/handler` and `composeHandlers()`",
    url: "https://github.com/honojs/hono/pull/5693",
    base: "9283c1559bad01fb71e68516029b264e0bcc6c8b",
    head: "08c35ced5ae85062782c77228053bf3e7b587c23",
  },
  // Test tooling: the pool prewarms a test file's imports while its worker starts.
  {
    repo: "vitest-dev/vitest",
    number: 12233,
    title: "perf(pool): prewarm test file imports while the worker starts",
    url: "https://github.com/vitest-dev/vitest/pull/12233",
    base: "1c01d047866344df755e7d0f870e6e7600936d41",
    head: "7e312f7fcc2bf8b1e4bc4b54a6f3e13919b917fc",
  },
  // Frontend data: a refactor of the query observer; file order shows each use before
  // what it uses.
  {
    repo: "TanStack/query",
    number: 12657,
    title: "refactor(query-core): simplify optimistic fetch state",
    url: "https://github.com/TanStack/query/pull/12657",
    base: "a6e62e22d7c01dbf975dfca835daa59a9b2fb0ec",
    head: "ba352536037eb034b69268409c584930c031dfac",
  },
  // Routing: one URL check, used by links, redirects, form actions and path generation.
  {
    repo: "remix-run/react-router",
    number: 15787,
    title: "[v7] Improve path generation and navigation URL validation",
    url: "https://github.com/remix-run/react-router/pull/15787",
    base: "03b5125bfc4a20e30a665988f370bcab5cbbf683",
    head: "5df9b4f646dda59a53e0606a06f9850a5a7b8395",
  },
  // Python: a GitHub client, the checks built on it and the workflow that runs them, a
  // chain seven deep.
  {
    repo: "django/django",
    number: 22172,
    title: "Fixed #37426 -- Added a pull request limit for new contributors.",
    url: "https://github.com/django/django/pull/22172",
    base: "11af25c0ae06c8275ebb8def8b8ca777a5660ed6",
    head: "24145597a836a4fbb5ae182e494fb98a9e432537",
  },
  // Python CLIs, a parser rewrite: dense (390 dependencies across 104 changes), with cycles.
  {
    repo: "pallets/click",
    number: 3924,
    title: "Parser rewrite 2",
    url: "https://github.com/pallets/click/pull/3924",
    base: "08b803cf32ceb2ae6a772c62d5da42757a897d44",
    head: "7a81527cb44fad28614e214b9c1089a6b0757659",
  },
  // Machine learning, a model added whole: 160 changes, and none that file order shows
  // before what it uses, so the order has little to fix.
  {
    repo: "huggingface/transformers",
    number: 51678,
    title: "Add qwen4",
    url: "https://github.com/huggingface/transformers/pull/51678",
    base: "cb8c218509de1d81d3d8521673a6cfc0b9b10fb1",
    head: "4906c77ca06737ecc56649c731cf105848224877",
  },
  // Validation, a feature spread thin: one new string format, and its message in 60 locales.
  {
    repo: "colinhacks/zod",
    number: 6571,
    title: "feat(v4): add z.iban() string format with mod-97 checksum (#6565)",
    url: "https://github.com/colinhacks/zod/pull/6571",
    base: "e54716cb5676f812cefea686eb07e2df961a0cf8",
    head: "49fdc9e4ceddf103fdfbb1b27b0ae7a99a36218e",
  },
];
