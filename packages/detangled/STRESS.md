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

## Baseline, 12 December 2026 (0.2.8)

Analysis on an Apple Silicon laptop, repositories already fetched. "Cycles" counts
dependency cycles, not the changes in them.

| Pull request | Stresses | Files | Changes | Dependencies | Cycles | Graph | Analysis |
|---|---|---:|---:|---:|---:|---:|---:|
| drizzle-orm#6612 | size | 377 | 2,675 | 6,288 | 39 | 6.0 MB | 9.0 s |
| elysia#1941 | size | 231 | 1,429 | 7,305 | 1 | 2.4 MB | 8.1 s |
| hono#5708 | size | 149 | 632 | 1,914 | 2 | 1.1 MB | 4.5 s |
| rich#4253 | mechanical | 73 | 493 | 2,122 | 1 | 631 KB | 3.2 s |
| h3#1524 | depth | 58 | 425 | 1,049 | 3 | 890 KB | 1.5 s |
| trpc#8125 | cycles | 47 | 282 | 698 | 4 | 783 KB | 2.0 s |
| xstate#6004 | cycles | 21 | 364 | 736 | 3 | 634 KB | 1.3 s |
| click#3924 | cycles | 24 | 98 | 390 | 1 | 201 KB | 1.1 s |
| query#12678 | scattered | 91 | 269 | 191 | 0 | 376 KB | 3.8 s |
| astro#19029 | scattered | 125 | 130 | 34 | 0 | 358 KB | 2.2 s |
| zod#6571 | scattered | 74 | 83 | 24 | 0 | 102 KB | 2.9 s |
| rich#3930 | generated | 32 | 86 | 107 | 0 | 455 KB | 0.9 s |
| transformers#51678 | order | 24 | 157 | 207 | 0 | 478 KB | 28 s |

## Findings

- **The viewer slows past a few hundred changes.** On the demo site, drizzle-orm#6612 took
  about 8 s to open and hono#5708 about 1.2 s; 300-odd changes open in about half a
  second.
- **The demo loads every graph at startup.** With drizzle-orm#6612 and hono#5708 in it, the
  data file grew from 0.5 MB to 11 MB and the map took 2.4 s to open instead of 0.9 s.
  Keep pull requests this big out of the showcase.
- **A large repository cost a git process per file.** transformers#51678 is not a big
  change, but `models/__init__.py` re-exports every model, so resolving one name read 2,300
  files, each with its own `git show`, and took 28 s. Files are now read in batches, parsed
  once when both sides have them, and read for declarations only unless they changed. On the
  same laptop, with the same graphs out: transformers#51678 4.3 s (from 29.3), hono#5708
  0.4 s (from 4.2), trpc#8125 0.4 s (from 1.8), click#3924 0.4 s (from 1.0). The table above
  is from before this.
