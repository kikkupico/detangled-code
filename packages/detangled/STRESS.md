# Stress tests

Pull requests that detangled finds hard, kept to measure it against as the analyser and the
viewer change. Each is pinned in [`scripts/stress-prs.json`](scripts/stress-prs.json), with
a note on what makes it hard, and measured by:

```sh
npm run stress            # every one; from packages/detangled
npm run stress -- cycles  # those whose repo or note match
```

The script analyses each with the current build, never from the graph cache, and prints
its files, changes, dependencies, cycles, the size of the graph and the time the analysis
took. The viewer is not measured: open the graph to see how it copes (`detangled --open`
on a checkout, or add the pull request to the showcase locally).

Three of them, smaller ones, are also in the demo (`src/showcase.ts`): click#3924,
transformers#51678 and zod#6571.

## What they stress

- **size**: hundreds or thousands of changes. The graph, the map and the reading page all
  get big.
- **mechanical**: one small edit repeated everywhere (formatting, annotations). Many
  changes, no story.
- **depth** and **cycles**: long chains of dependencies, or changes that use each other, so
  no order puts every definition first.
- **scattered**: changes that don't use each other, so there is little to order and the map
  is mostly separate dots.
- **generated**: huge generated declarations.
- **order**: file order already shows nothing before what it uses, so dependency order has
  nothing to fix.

## Baseline, 12 December 2026 (after 0.2.8)

Analysis on an Apple Silicon laptop, repositories already fetched. "Cycles" counts
dependency cycles, not the changes in them.

| Pull request | Stresses | Files | Changes | Dependencies | Cycles | Graph | Analysis |
|---|---|---:|---:|---:|---:|---:|---:|
| drizzle-orm#6612 | size | 377 | 2,675 | 6,419 | 39 | 6.0 MB | 2.1 s |
| elysia#1941 | size | 231 | 1,429 | 7,298 | 1 | 2.4 MB | 0.7 s |
| hono#5708 | size | 149 | 632 | 2,082 | 2 | 1.1 MB | 0.5 s |
| rich#4253 | mechanical | 73 | 493 | 2,145 | 1 | 632 KB | 0.7 s |
| h3#1524 | depth | 58 | 425 | 1,047 | 2 | 890 KB | 0.3 s |
| trpc#8125 | cycles | 47 | 282 | 694 | 4 | 783 KB | 0.4 s |
| xstate#6004 | cycles | 21 | 364 | 736 | 3 | 634 KB | 0.3 s |
| click#3924 | cycles | 24 | 98 | 392 | 1 | 201 KB | 0.5 s |
| query#12678 | scattered | 91 | 269 | 330 | 0 | 380 KB | 0.6 s |
| astro#19029 | scattered | 125 | 130 | 36 | 0 | 358 KB | 0.6 s |
| zod#6571 | scattered | 74 | 83 | 28 | 0 | 103 KB | 0.4 s |
| rich#3930 | generated | 32 | 86 | 107 | 0 | 455 KB | 0.3 s |
| transformers#51678 | order | 24 | 157 | 207 | 0 | 478 KB | 3.9 s |

## Findings

- **The viewer slows past a few hundred changes.** On the demo site, drizzle-orm#6612 took
  about 8 s to open and hono#5708 about 1.2 s; 300-odd changes open in about half a
  second.
- **The demo loads every graph at startup.** With drizzle-orm#6612 and hono#5708 in it, the
  data file grew from 0.5 MB to 11 MB and the map took 2.4 s to open instead of 0.9 s.
  Keep pull requests this big out of the showcase.
- **A large repository cost a git process per file.** transformers#51678 is not a big
  change, but `models/__init__.py` re-exports every model, so resolving one name read 2,300
  files, each with its own `git show`, and took 28 s in 0.2.8. Files are now read in
  batches, parsed once when both sides have them, and read for declarations only unless
  they changed; what is left of its time is mostly tree-sitter's.
- **In a monorepo, packages that import each other by name looked unrelated.** Following
  workspace packages added 139 dependencies to query#12678, which had 191, and 172 to
  hono#5708, which had 1,914.
