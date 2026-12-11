import { test, expect } from './fixtures'
import { parseGraph } from '../src/parseGraph'
import { computeActiveLayout } from '../src/algorithms/computeLayout'
import { computeAdaptiveOpts } from '../src/algorithms/adaptive'
import { latticeAlgorithm } from '../src/algorithms/squareLattice'
import { renderWashEdges } from '../src/edgeRender'

// A graph with a mirror axis down the middle: one root, two lanes of three, and a single
// node they all converge on. Rows of 1, 2, 6 and 1 — deliberately mixed parity, because
// that is exactly what used to break. Streams centres every row on the same axis, and the
// lattice's grid snap must not move odd-count rows one way and even-count rows the other.
const SYMMETRIC_YAML = `meta:
  title: Symmetric
nodes:
  root: { title: Root, content: x }
  left: { title: Left, content: x, parents: [root] }
  right: { title: Right, content: x, parents: [root] }
  l1: { title: L1, content: x, parents: [left] }
  l2: { title: L2, content: x, parents: [left] }
  l3: { title: L3, content: x, parents: [left] }
  r1: { title: R1, content: x, parents: [right] }
  r2: { title: R2, content: x, parents: [right] }
  r3: { title: R3, content: x, parents: [right] }
  end: { title: End, content: x, parents: [l1, l2, l3, r1, r2, r3] }
`

test.describe('Lattice layout', () => {
  // The lattice bakes a -45° rotation into its node positions, so a graph whose streams
  // layout is symmetric about a vertical axis comes out symmetric about a line of slope
  // +1 through its centroid. Every node must have a partner across that line.
  test('a symmetric graph lays out symmetrically', () => {
    const graph = parseGraph(SYMMETRIC_YAML)
    const spacing = computeAdaptiveOpts(graph, latticeAlgorithm).spacing
    const nodes = computeActiveLayout(graph).layoutNodes
    expect(nodes.length).toBe(10)

    const cx = nodes.reduce((t, n) => t + n.x, 0) / nodes.length
    const cy = nodes.reduce((t, n) => t + n.y, 0) / nodes.length
    const b = cx - cy // the mirror line is y = x - b

    let worst = 0
    for (const p of nodes) {
      const mirrored = { x: p.y + b, y: p.x - b }
      let nearest = Infinity
      for (const q of nodes) nearest = Math.min(nearest, Math.hypot(q.x - mirrored.x, q.y - mirrored.y))
      worst = Math.max(worst, nearest)
    }

    // Exact, not approximate. Snapping each row's leftmost item to the grid — the rule
    // this replaced — leaves the two parity classes half a spacing apart, which shows up
    // here as an error of 1.0 rather than 0.
    expect(worst / spacing).toBeLessThan(0.01)
  })

  // The lattice mirrors its layout before rotating, so a level reads right to left (see
  // mirrorX). The point is the -45deg rotation: it sends a level's spread up and to the
  // right, so unmirrored the first node of a level sat at the BOTTOM of its diagonal and
  // the level had to be read upwards.
  //
  // Asserted on the baked node positions, which is where it is visible: within one level
  // every node shares a pre-rotation row, and rotation is monotone in x along a row, so
  // whatever order the level reads in on screen is the order it was laid out in.
  test('a level reads right to left', () => {
    // Three siblings with nothing to tell them apart but their ids — no `order`, one
    // shared parent, so identical barycenters — which leaves streams' last tiebreak,
    // ordering them alphabetically. Unmirrored that is alpha, bravo, charlie left to
    // right; this is the assertion that it is not.
    const graph = parseGraph(`meta:
  title: Siblings
nodes:
  root: { title: Root, content: x }
  alpha: { title: Alpha, content: x, parents: [root] }
  bravo: { title: Bravo, content: x, parents: [root] }
  charlie: { title: Charlie, content: x, parents: [root] }
`)
    const nodes = computeActiveLayout(graph).layoutNodes
    const x = (id: string) => nodes.find((n) => n.id === id)!.x
    expect(x('alpha')).toBeGreaterThan(x('bravo'))
    expect(x('bravo')).toBeGreaterThan(x('charlie'))

    // And the level really is one level — three nodes spread along the diagonal that runs
    // up to the right, so the one furthest right is also the one highest up.
    const y = (id: string) => nodes.find((n) => n.id === id)!.y
    expect(y('alpha')).toBeLessThan(y('bravo'))
    expect(y('bravo')).toBeLessThan(y('charlie'))
  })

  // The snap's own job, which the symmetry fix must not have cost: every row in phase on
  // one grid, so the rotated result reads as a diamond rather than an uneven rhombus.
  test('every row stays in phase on a shared grid', () => {
    const graph = parseGraph(SYMMETRIC_YAML)
    const spacing = computeAdaptiveOpts(graph, latticeAlgorithm).spacing
    // Measured before rotation, where the grid actually is: `edges` keep that frame.
    const { edges } = computeActiveLayout(graph)
    const xs = edges.flatMap((e) => [e.fromPos.x, e.toPos.x])
    const origin = Math.min(...xs)
    for (const x of xs) {
      const steps = (x - origin) / (spacing / 2)
      expect(Math.abs(steps - Math.round(steps))).toBeLessThan(0.01)
    }
  })
})

test.describe('Edge drawing on the lattice', () => {
  // A 45° rotation maps the eight compass directions onto themselves, so an edge running
  // along one of the layout's own directions lands on a clean screen direction: dx/dy = 0
  // becomes the down-right diagonal, +1 becomes dead horizontal, -1 becomes dead
  // vertical. Those are drawn as straight lines with no port offset — a ±12px offset over
  // a 150px run tilts the line about 4.5°, and not being tilted is the entire point.
  test('an edge along a lattice direction is drawn as a straight line', () => {
    const chain = ['meta:', '  title: Chain', 'nodes:',
      '  a: { title: A, content: x }',
      '  b: { title: B, content: x, parents: [a] }',
      '  c: { title: C, content: x, parents: [b] }',
    ].join('\n')
    const { edges } = computeActiveLayout(parseGraph(chain))
    expect(edges.length).toBe(2)

    for (const e of edges) {
      const slope = (e.toPos.x - e.fromPos.x) / (e.toPos.y - e.fromPos.y)
      expect(Math.abs(slope)).toBeLessThan(0.07) // one node per row: dead on the direction
    }
  })

  // Edges converging on one node meet above it and share the approach, the way transit
  // lines share a trunk before a terminus — one line arriving instead of four restating
  // the same fact through the most crowded part of the picture.
  test('edges converging on a node share a trunk', () => {
    const fan = ['meta:', '  title: Fan', 'nodes:',
      '  p1: { title: P1, content: x }',
      '  p2: { title: P2, content: x }',
      '  p3: { title: P3, content: x }',
      '  p4: { title: P4, content: x }',
      '  hub: { title: Hub, content: x, parents: [p1, p2, p3, p4] }',
    ].join('\n')
    const { edges } = computeActiveLayout(parseGraph(fan))
    const incoming = edges.filter((e) => e.to === 'hub')
    expect(incoming.length).toBe(4)

    const trunks = incoming.map((e) => e.waypoints.find((w) => w.trunk))
    expect(trunks.every(Boolean)).toBe(true)
    // One meeting place, not four.
    const distinct = new Set(trunks.map((t) => `${t!.x.toFixed(3)},${t!.y.toFixed(3)}`))
    expect(distinct.size).toBe(1)
    // It sits above the hub, short of it.
    const hub = incoming[0].toPos
    expect(trunks[0]!.x).toBeCloseTo(hub.x, 5)
    expect(trunks[0]!.y).toBeLessThan(hub.y)
  })

  // Two parents is not a convergence worth drawing as one line.
  test('a pair of edges is left alone', () => {
    const pair = ['meta:', '  title: Pair', 'nodes:',
      '  p1: { title: P1, content: x }',
      '  p2: { title: P2, content: x }',
      '  kid: { title: Kid, content: x, parents: [p1, p2] }',
    ].join('\n')
    const { edges } = computeActiveLayout(parseGraph(pair))
    expect(edges.some((e) => e.waypoints.some((w) => w.trunk))).toBe(false)
  })
})

// Roads, not diagram lines: an edge's width says how much of the graph runs through it,
// and each is drawn in a casing so a crossing reads as one passing over the other. The
// paint order is the load-bearing part — quiet first, busy last — because a casing only
// breaks what was drawn before it.
test.describe('Edges as roads', () => {
  test('an edge carrying the whole graph is drawn heavier than a spur', () => {
    const yaml = ['meta:', '  title: Traffic', 'nodes:',
      '  root: { title: Root, content: x }',
      '  spine: { title: Spine, content: x, parents: [root] }',
      '  a: { title: A, content: x, parents: [spine] }',
      '  b: { title: B, content: x, parents: [spine] }',
      '  c: { title: C, content: x, parents: [spine] }',
      '  spur: { title: Spur, content: x, parents: [root] }',
    ].join('\n')
    const { edges } = computeActiveLayout(parseGraph(yaml))
    const rendered = renderWashEdges(edges, 20)
    const byPair = new Map(rendered.map((r, i) => [`${edges[i].from}->${edges[i].to}`, r.weight]))

    // Every route through the graph but one passes root→spine; only one ends at the spur.
    expect(byPair.get('root->spine')!).toBeGreaterThan(byPair.get('root->spur')!)
    // Weights are normalized, so the busiest edge anchors the top of the range.
    expect(Math.max(...rendered.map((r) => r.weight))).toBeCloseTo(1, 5)
    expect(Math.min(...rendered.map((r) => r.weight))).toBeCloseTo(0, 5)
  })

})
