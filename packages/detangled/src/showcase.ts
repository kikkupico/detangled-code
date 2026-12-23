// The pull requests the website's demo and `detangled app` open onto. Each range is pinned
// (the merge-base GitHub diffs against, and the head that merged), so the showcase needs no
// `gh` login and never drifts.
//
// Each is here for something its graph shows, which `about` says on the website's card, not
// to cover every language detangled reads. All are from permissively licensed projects: the
// website carries their diffs. None is huge: the pull requests that are go in STRESS.md, to
// measure detangled against.
import type { PrPin } from './github.js';

export interface ShowcasePin extends PrPin {
  /** What it is mostly written in, for the website's card. */
  languages: string;
  /** What there is to see in its graph, in a sentence. */
  about: string;
}

export const SHOWCASE: readonly ShowcasePin[] = [
  {
    repo: "trpc/trpc",
    number: 8236,
    title: "feat(client): take a per-call retry function in `context.retry`",
    url: "https://github.com/trpc/trpc/pull/8236",
    base: "8ec0609ed36471d9613cb182dd165f5202397057",
    head: "d3cd3bb3ea671dc6938ad92f381627ac195f5edc",
    languages: "TypeScript",
    about: "A new retry type, then the link that takes it, then the client that passes it through.",
  },
  {
    repo: "cli/cli",
    number: 15235,
    title: "Support SHA-256 repositories in `repo create`, `extension create` and `pr create`",
    url: "https://github.com/cli/cli/pull/15235",
    base: "9171e63e7e6028db976bd064d9f65ce62c93d2ff",
    head: "68490104a4ab560da96a228155a13a61a6cece1e",
    languages: "Go",
    about: "In file order, over half its links run backwards: you meet the use before the thing it uses.",
  },
  {
    repo: "rust-lang/docs.rs",
    number: 3813,
    title: "Register build servers in the database and list them on the about builds page",
    url: "https://github.com/rust-lang/docs.rs/pull/3813",
    base: "665adc0786d53af5236092ff63b9f19f0d38ff8f",
    head: "680e0749a253ba36312e0c8c5838c9aa15ef9df3",
    languages: "Rust, SQL",
    about: "A migration adds a table, and the Rust code that writes to it leads back to it.",
  },
  {
    repo: "mockito/mockito",
    number: 3870,
    title: "Add `ValueRenderer` plugin",
    url: "https://github.com/mockito/mockito/pull/3870",
    base: "116a4d6231dc35f90543060af41dcde00fe4e2ae",
    head: "93d9827157e4089b63f4e53015391bbe84afb8b6",
    languages: "Java",
    about: "One new interface holds it together: about a quarter of the changes use it directly.",
  },
  {
    repo: "pallets/click",
    number: 3924,
    title: "Parser rewrite 2",
    url: "https://github.com/pallets/click/pull/3924",
    base: "08b803cf32ceb2ae6a772c62d5da42757a897d44",
    head: "7a81527cb44fad28614e214b9c1089a6b0757659",
    languages: "Python",
    about: "A parser rewrite, and the densest graph here, with cycles in it.",
  },
  {
    repo: "haskell/haskell-language-server",
    number: 5193,
    title: "Retrie action refactoring",
    url: "https://github.com/haskell/haskell-language-server/pull/5193",
    base: "a70e61d6fbd12dc5042a3ed7a032ef7debceff92",
    head: "ee4a8ad8c834fa9cb02d471507b9f63df8ed0127",
    languages: "Haskell",
    about: "A functional refactoring: small functions and types built on one another, eight deep.",
  },
  {
    repo: "TanStack/query",
    number: 12657,
    title: "refactor(query-core): simplify optimistic fetch state",
    url: "https://github.com/TanStack/query/pull/12657",
    base: "a6e62e22d7c01dbf975dfca835daa59a9b2fb0ec",
    head: "ba352536037eb034b69268409c584930c031dfac",
    languages: "TypeScript",
    about: "Small but tangled: most of its links run backwards in file order.",
  },
  {
    repo: "huggingface/transformers",
    number: 51678,
    title: "Add qwen4",
    url: "https://github.com/huggingface/transformers/pull/51678",
    base: "cb8c218509de1d81d3d8521673a6cfc0b9b10fb1",
    head: "4906c77ca06737ecc56649c731cf105848224877",
    languages: "Python",
    about: "A whole model added at once, in chains up to ten deep.",
  },
];
