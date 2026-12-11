# Staying smooth on a slow phone

The app's two live surfaces — the map and the graph view — are SVG scenes under a camera
that moves every frame. That is fine on a laptop and unforgiving on a five-year-old
Android: the work per frame scales with how much of the graph is on screen, and the
budget is 16 milliseconds whatever the device.

Two things keep it honest: a **tier**, chosen per device, and a **frame meter** you can
turn on to check the answer rather than assume it.

## The tier

`src/perf.ts` picks `full` or `lite` once, before the first paint, and stamps
`perf-lite` on `<html>`. `src/perf.css` hangs off that class.

It guesses from device hints — `navigator.deviceMemory` at 4 GB or less, Data Saver, or a
low core count on a touch-primary device — and then it **measures**. Every painted frame
of camera motion is timed (`noteCameraFrame`, called from the map camera's one
render-per-frame flush); when half of a 45-frame window misses 34 ms, the tier drops to
`lite` and stays there. Nothing samples while the map is still: a standing animation frame
is itself a cost on the devices this exists to help.

It degrades one way only. A device that recovers is not promoted back mid-session, because
the promotion would be visible as the map changing how it looks under the reader.

### The rule

**A tier changes what the app draws, never what it can do.** Everything reachable in
`full` is reachable in `lite`: the same nodes, labels, panels, prose and gestures. What
goes is ornament with a per-frame cost, and per-frame work whose result nobody can see:

| Dropped in `lite` | Why it costs |
|---|---|
| `backdrop-filter` on every panel, bar and scrim | Re-blurs what is behind it on every frame anything underneath moves — and on the map, something always is |
| `drop-shadow()` on node discs | A filter region per node, re-rasterised per frame. The selected node keeps its heavy black ring, which is the part that marks it |
| Opacity / fill-opacity transitions on map geometry | Hundreds of concurrent compositor animations, started at the moment the main thread is busiest. Values still change — they just land on the frame that decided them |
| The second (major) grid pitch | A second viewport-sized pattern fill, re-tiled every frame, at the floor of visibility by its own design note |
| Half the candidate placements for region names, and the pass that keeps a name clear of nodes it isn't about | The only part of label layout that scales with graph size |
| The interior of a graph below 15% of its zoom reveal | Every disc, glyph and ribbon, drawn at a few percent alpha |
| Off-screen draw margin: 200px → 60px | Graphs the reader cannot see, drawn in full at node zoom |
| Anti-aliasing on grid hairlines | A 4%-opacity hairline, anti-aliased across the whole viewport, every frame |
| The idle prefetch of the editor's chunk | A second of compile for code this visit may never run. It loads on demand instead, behind a loader |

`e2e/perf-tier.test.ts` is what stops this becoming a feature flag: it opens the map on the
cheap tier, reads a card, walks a link and moves the camera.

### Overriding it

- `?perf=lite`, `?perf=full`, `?perf=auto` — for this load.
- The `full` / `lite` / `auto` buttons in the HUD, or `setPerfOverride()`, which persist.

An explicit choice also switches the watchdog off; nothing measured overrides something
asked for.

## The frame meter

`?perf-hud=1` mounts `src/PerfHud.tsx` in the corner: the tier and what it was picked
from, live fps, p95 and worst frame over the last two seconds, how many SVG elements are
on screen, and a strip of one bar per recent frame — green under budget, amber over it,
red at double. Drag the map and watch the strip.

It is opt-in and in its own chunk. It is also the one place in the app that deliberately
keeps a standing animation frame, because the honest way to measure a frame budget is not
to spend part of it on a meter for people who never asked for one.

## What actually made it fast

Worth knowing before adding to any of it, because all four are easy to undo by accident.

**The camera is not React state where it doesn't have to be.** In the graph view it is a
ref, and moving it writes one CSS transform. The scene inside is in layout coordinates and
does not move relative to itself, so a pan that used to re-run the largest component in
the app sixty times a second now costs a string assignment.

**On the map the pan and the zoom are separate groups.** `.map-world` carries the
translate, `.map-terrain` the scale, and everything under them is either in world
coordinates or in screen coordinates with the translate taken back out (`MapLabels`). A
drag rewrites one attribute; the memos on `MapBlob` and `MapLabels` — which compare the
fields they read, not object identity, because `frames` is rebuilt every frame — see
identical props and skip. Region-name placement, the most expensive thing on the map's
critical path, does not run during a pan at all.

**Renders are coalesced to one per frame.** A 120 Hz digitizer against a 60 Hz panel means
several pointer moves between two frames. The camera writes its ref synchronously, so
gesture maths stays exact, and asks for a single render on the next frame.

**Expensive subtrees are held as memoised elements.** react-markdown re-parses its document
on every render and has no memo of its own, so the map's details panel — a sibling of the
canvas, and therefore re-rendered on every frame of every pan — was re-parsing the prose of
every node on screen at 60 Hz. Both the panel (`detailsPanel` in `MapView`) and the prose
inside it (`body` in `NodeContent`) are now held elements with checked dependency lists.
Anything handed down into one of those has to be stable; that is why `selectNodeHere`
exists.

## Virtualization: only what is on screen

The map has always dropped whole graphs that are off screen. That stops being enough the
moment the reader is *inside* one: measured on a 300-node graph at reading zoom, **14 of
its 300 nodes were on screen, 66 of its 593 edges, and 12 of its 300 labels**. The other
95% were in the document being reconciled, styled and composited for nobody.

`MapView` now computes a **cull rectangle** and `MapBlob` / `MapLabels` leave out anything
that misses it. The rectangle is the camera's viewport, *snapped* to a grid of
quarter-screens and padded by one cell — because a rectangle read straight off the camera
changes every frame of a pan, which would undo the memos that make panning cheap. Snapped,
it is equal-by-value for a quarter-screen of travel; padded, whatever scrolls in was
already drawn. It costs keeping about twice the viewport live in each axis, which is still
an order of magnitude less than everything.

Edges need a bounding box to be culled against, and theirs is computed once when the
detail is built (`graphDetail.ts`): the numeric hull of the path's `d` — which contains
the curve, since a Bézier lies inside its control points — mapped through the layout's
rotation into the frame the nodes live in. The rotation is carried as numbers on
`LayoutResult.rotate` so nobody has to parse the transform string back apart. Both steps
are deliberately conservative: for "is this on screen", too big is the safe way to be
wrong.

The reading column is virtualized too, but by the browser. It holds the graph's whole
text — a section per node, ten thousand elements for a 300-node graph — so
`.map-details-section` carries `content-visibility: auto` with
`contain-intrinsic-size: auto 260px`. Off-screen sections are not laid out, styled or
painted; `auto` in the intrinsic size means the browser remembers each section's real
height once it has been rendered, so scroll offsets stay honest. Measured: the column
opens in **1050ms instead of 1649ms**, and scrolls at **58.5fps instead of 27**.

## What the profiler said, and why the map is still SVG

The obvious next step from here was to move the map off SVG onto a canvas. Measured, it
would have been wasted work, and the measurements are worth keeping because they are so
counter-intuitive.

Benchmark: a 300-node graph at reading zoom, production build, 6× CPU throttle, dragging
the map for sixty pointer moves while sampling `requestAnimationFrame` deltas
(`?perf-hud=1` shows the same numbers live).

Hiding one layer at a time changed nothing outside noise — and hiding **the entire map
SVG** changed nothing either: 29.6fps with the whole scene gone, against 29.7 with it all
drawn. Whatever the frames were going on, it was not drawing the map. A CPU profile agreed:
~80% of samples in JavaScript, ~14% in browser internals. The map was not paint-bound, so
a canvas — which has to rasterise the same pixels, and would cost the accessibility tree,
the DOM the e2e suite drives, and text fidelity — had nothing to offer it.

What the frames were actually going on: `useSpeech` returned a **fresh object literal on
every render**. Its `speak` and `stop` were already stable; the wrapper around them was
not. `stopTour` lists the controller as a dependency, the memoised details panel lists
`stopTour`, and the map re-renders on every frame of every camera move — so a pan
reconciled the graph's entire text, section by section, sixty times a second. One
`useMemo` on that return took the same drag from **29.7fps to 59.5**.

Two lessons worth keeping. Bisecting by hiding layers found the answer faster than
reading code would have, and it found it by *excluding* everything anyone would have
guessed. And a single unstable object identity, four call sites away from the thing that
got slow, cost more than every node, edge, label and blob on screen put together.

If the map ever does become paint-bound, the layers to move are the grid (two
viewport-sized pattern fills, re-tiled per frame, no semantics, nothing asserts on them)
and the edge ribbons (high count, never interactive, never labelled). Node discs, labels
and blobs should stay in SVG: they are what the hit-testing, the accessibility tree and
the tests all address.

## Startup

The opening bundle went from **1040 KB to 593 KB** (332 → 191 KB gzipped), which on a
low-end phone is mostly parse and compile time rather than download.

- **KaTeX is demand-loaded** (`src/mathPlugins.ts`): 260 KB of JavaScript and 29 KB of CSS
  that almost no graph needs. Prose renders immediately either way; where there is maths,
  the source shows for the moment the chunk is in flight and then typesets itself.
- **Routes that are not the way in are split**: the editor, study, key transfer, embed and
  the two dev pages. The landing page and the map stay eager, because one of them is what
  every visit starts on. The editor's chunk is warmed on idle in the `full` tier.
- **The QR modal** takes its 24 KB library with it.

## Numbers

Same protocol throughout: 300-node graph, reading zoom, production build, 6× CPU
throttle, a sixty-move drag over the map with the reading column open.

| | before | after |
|---|---|---|
| average | 26.9 fps | **59.5 fps** |
| 95th-percentile frame | 100 ms | **16.7 ms** |
| worst frame | 200 ms | **33.3 ms** |
| SVG elements on screen | 1837 | **343** |
| opening bundle | 1040 KB | **593 KB** |

A word on running these yourself: benchmark the **production** build, not the dev server —
React in development mode double-invokes every render under StrictMode, which buries the
signal. And check that the camera actually moved: an early version of this drag started at
a fixed x that landed on the reading column, so it measured a pan that never happened and
reported a 25% improvement that did not exist.

## Two smaller ones, easy to reintroduce

The blob-shape cache (`shapeCache.ts`) is parsed once per tab and written on a trailing
timer; it used to re-parse the whole cache per lookup and re-serialise it per graph during
the opening load. The graph view's level-of-detail watcher runs when the camera moves
rather than on a standing animation frame that woke the main thread sixty times a second
to look at a still picture.
