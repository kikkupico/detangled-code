import { test, expect } from './fixtures'
import { parseGraph } from '../src/parseGraph'
import { deriveViewGraph, groupTints, GROUP_TINTS, familyTints, groupHatchAngles, HATCH_ANGLES } from '../src/viewGraph'
import { streamsAlgorithm } from '../src/algorithms/streams'
import { splitIntoComponents } from '../src/algorithms/components'
import { computeActiveLayout } from '../src/algorithms/computeLayout'


// Pure-function tests for the groups feature plus the browser happy path (at the
// bottom). Serial for the same reason as graphs.test.ts: browser navigation can
// destabilize concurrent API calls under Miniflare dev-mode load.
test.describe.configure({ mode: 'serial' })

const GROUPED_YAML = `meta:
  title: Groups test
nodes:
  intro:
    title: Intro
    content: Start here.
  core:
    title: Core methods
    short_title: Core
    kind: group
    parents: [intro]
  alpha:
    title: Alpha
    group: core
    parents: [intro]
    content: Alpha content.
  beta:
    title: Beta
    group: core
    parents: [alpha]
    content: Beta content.
`

test.describe('Groups: parsing and membership', () => {
  test('kind: group and group: fields parse; members derived', () => {
    const g = parseGraph(GROUPED_YAML)
    expect(g.nodes.core.isGroup).toBe(true)
    expect(g.nodes.alpha.isGroup).toBe(false)
    expect(g.nodes.alpha.group).toBe('core')
    expect(g.nodes.core.members.sort()).toEqual(['alpha', 'beta'])
    expect(g.nodes.alpha.members).toEqual([])
    // membership is not an edge: core's DAG children are unaffected
    expect(g.nodes.core.children).toEqual([])
    expect(g.nodes.core.parents).toEqual(['intro'])
  })

  test('invalid memberships are excluded from members but kept raw', () => {
    const g = parseGraph(`nodes:
  plain:
    title: Plain
  dangling:
    title: Dangling
    group: nope
  notgroup:
    title: NotGroup
    group: plain
  selfref:
    title: Self
    kind: group
    group: selfref
`)
    expect(g.nodes.dangling.group).toBe('nope')
    expect(g.nodes.notgroup.group).toBe('plain')
    expect(g.nodes.plain.members).toEqual([])
    expect(g.nodes.selfref.members).toEqual([])
  })

  test('membership cycles drop links of cycle nodes only; hangers-on survive', () => {
    const g = parseGraph(`nodes:
  g1:
    title: G1
    kind: group
    group: g2
  g2:
    title: G2
    kind: group
    group: g1
  hanger:
    title: Hanger
    group: g1
`)
    expect(g.nodes.g1.members).toEqual(['hanger'])
    expect(g.nodes.g2.members).toEqual([])
  })

  test('nested membership chains resolve', () => {
    const g = parseGraph(`nodes:
  outer:
    title: Outer
    kind: group
  inner:
    title: Inner
    kind: group
    group: outer
  leaf:
    title: Leaf
    group: inner
`)
    expect(g.nodes.outer.members).toEqual(['inner'])
    expect(g.nodes.inner.members).toEqual(['leaf'])
  })
})

// brief → {team group: scout, draft, ship} → review; ship also lists its own group
// as a parent (member↔own-group edge).
const VIEW_YAML = `nodes:
  brief:
    title: Brief
  team:
    title: Team A
    kind: group
    parents: [brief]
  scout:
    title: Scout
    group: team
    parents: [brief]
  draft:
    title: Draft
    group: team
    parents: [brief]
  ship:
    title: Ship
    group: team
    parents: [scout, draft, team]
  review:
    title: Review
    parents: [ship]
`

const NESTED_YAML = `nodes:
  root:
    title: Root
  outer:
    title: Outer
    kind: group
  inner:
    title: Inner
    kind: group
    group: outer
  leaf1:
    title: Leaf1
    group: inner
    parents: [root]
  leaf2:
    title: Leaf2
    group: outer
    parents: [root]
`

test.describe('Groups: deriveViewGraph', () => {
  test('graphs without groups pass through untouched', () => {
    const g = parseGraph('nodes:\n  a:\n    title: A\n')
    const vm = deriveViewGraph(g, new Set())
    expect(vm.graph).toBe(g)
    expect(vm.boxes).toEqual([])
  })

  test('expanded: group becomes a box, not a node; own edges on the box', () => {
    const g = parseGraph(VIEW_YAML)
    const vm = deriveViewGraph(g, new Set())
    expect(vm.graph.nodes.team).toBeUndefined()
    expect(vm.boxes).toHaveLength(1)
    expect(vm.boxes[0].groupId).toBe('team')
    expect(vm.boxes[0].memberIds.sort()).toEqual(['draft', 'scout', 'ship'])
    expect(vm.boxes[0].parents).toEqual(['brief'])
    expect(vm.boxes[0].children).toEqual(['ship']) // member↔own-group edge → border edge
    expect(vm.graph.nodes.ship.parents.sort()).toEqual(['draft', 'scout']) // team ref dropped
  })

  test('collapsed: pill absorbs members, dedupes edges, recomputes depth', () => {
    const g = parseGraph(VIEW_YAML)
    const vm = deriveViewGraph(g, new Set(['team']))
    expect(Object.keys(vm.graph.nodes).sort()).toEqual(['brief', 'review', 'team'])
    expect(vm.graph.nodes.team.parents).toEqual(['brief']) // 4 raw paths → 1 edge
    expect(vm.graph.nodes.review.parents).toEqual(['team'])
    expect(vm.pillCounts.get('team')).toBe(3)
    expect(vm.absorbedBy.get('ship')).toBe('team')
    expect(vm.graph.nodes.team.depth).toBe(1)
    expect(vm.graph.nodes.review.depth).toBe(2)
    expect(vm.graph.roots).toEqual(['brief'])
    expect(vm.boxes).toEqual([])
  })

  test('nested: inner collapsed → inner pill counts as outer box member', () => {
    const g = parseGraph(NESTED_YAML)
    const vm = deriveViewGraph(g, new Set(['inner']))
    expect(vm.graph.nodes.inner).toBeDefined()
    expect(vm.pillCounts.get('inner')).toBe(1)
    const outer = vm.boxes.find((b) => b.groupId === 'outer')
    expect(outer?.memberIds.sort()).toEqual(['inner', 'leaf2'])
  })

  test('nested: outer collapsed wins regardless of inner state', () => {
    const g = parseGraph(NESTED_YAML)
    for (const collapsed of [new Set(['outer']), new Set(['outer', 'inner'])]) {
      const vm = deriveViewGraph(g, collapsed)
      expect(Object.keys(vm.graph.nodes).sort()).toEqual(['outer', 'root'])
      expect(vm.pillCounts.get('outer')).toBe(2) // leaf1 + leaf2; inner group not counted
      expect(vm.absorbedBy.get('inner')).toBe('outer')
      expect(vm.graph.nodes.outer.parents).toEqual(['root'])
    }
  })

  test('box↔box DAG edges surface as boxParents; collapse reroutes them to the pill', () => {
    const g = parseGraph(`nodes:
  root:
    title: Root
  ga:
    title: GA
    kind: group
    parents: [root]
  a1:
    title: A1
    group: ga
    parents: [root]
  gb:
    title: GB
    kind: group
    parents: [ga]
  b1:
    title: B1
    group: gb
    parents: [a1]
`)
    // Both expanded: gb's edge from ga is a border-to-border box edge, not a node edge.
    const vm = deriveViewGraph(g, new Set())
    const gb = vm.boxes.find((b) => b.groupId === 'gb')!
    expect(gb.boxParents).toEqual(['ga'])
    expect(gb.parents).toEqual([])
    expect(vm.boxes.find((b) => b.groupId === 'ga')!.boxParents).toEqual([])

    // ga collapsed: the same edge reroutes to the pill via ordinary parents.
    const vm2 = deriveViewGraph(g, new Set(['ga']))
    const gb2 = vm2.boxes.find((b) => b.groupId === 'gb')!
    expect(gb2.boxParents).toEqual([])
    expect(gb2.parents).toEqual(['ga'])
  })

  test('membership ancestors and descendants never appear in boxParents', () => {
    const g = parseGraph(`nodes:
  root:
    title: Root
  gout:
    title: GOut
    kind: group
    parents: [gin]
  gin:
    title: GIn
    kind: group
    group: gout
    parents: [gout]
  c1:
    title: C1
    group: gin
    parents: [root]
`)
    const vm = deriveViewGraph(g, new Set())
    // gin's parent gout contains it; gout's parent gin is inside it — neither renders.
    expect(vm.boxes.find((b) => b.groupId === 'gin')!.boxParents).toEqual([])
    expect(vm.boxes.find((b) => b.groupId === 'gout')!.boxParents).toEqual([])
  })

  test('empty groups stay pills with count 0; stale collapsed ids ignored', () => {
    const g = parseGraph(`nodes:
  a:
    title: A
  hollow:
    title: Hollow
    kind: group
    parents: [a]
`)
    const vm = deriveViewGraph(g, new Set(['ghost', 'hollow']))
    expect(vm.graph.nodes.hollow).toBeDefined()
    expect(vm.pillCounts.get('hollow')).toBe(0)
    expect(vm.boxes).toEqual([])
    expect(vm.graph.nodes.hollow.parents).toEqual(['a'])
  })
})

test.describe('Groups: tints', () => {
  test('group tints are distinct per group and stable in document order', () => {
    const g = parseGraph(NESTED_YAML)
    const tints = groupTints(g)
    // First group in document order takes the first colour; the assignment depends on the
    // graph alone, so it is the same every time and can't be moved by collapse state.
    expect(tints.get('outer')).toBe(GROUP_TINTS[0])
    expect(groupTints(parseGraph(NESTED_YAML))).toEqual(tints)
    expect(tints.get('outer')).not.toBe(tints.get('inner'))
    expect(tints.has('leaf1')).toBe(false) // only groups get a tint
  })

  // An inner region is drawn ON its parent's wash and siblings are drawn against each
  // other, so a colour that merely differs is not enough — two of them a few degrees apart
  // stack into one muddy tone. The whole point of the palette is that neighbours land on
  // opposite sides of the hue wheel.
  test('groups drawn against each other get colours that are far apart', () => {
    const hue = (hex: string) => {
      const [r, gr, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      const mx = Math.max(r, gr, b)
      const span = mx - Math.min(r, gr, b)
      if (!span) return 0
      const h = mx === r ? (gr - b) / span + (gr < b ? 6 : 0) : mx === gr ? (b - r) / span + 2 : (r - gr) / span + 4
      return h * 60
    }
    const apart = (a: string, b: string) => {
      const d = Math.abs(hue(a) - hue(b)) % 360
      return d > 180 ? 360 - d : d
    }

    const nested = groupTints(parseGraph(NESTED_YAML))
    expect(apart(nested.get('outer')!, nested.get('inner')!)).toBeGreaterThan(60)

    // Siblings with no edge between them: nothing joins `wing1` to `wing2`, but both hang
    // off `hub`, so a layout has to put them next to each other.
    const siblings = parseGraph(`nodes:
  hub:
    title: Hub
${['wing1', 'wing2', 'wing3', 'wing4']
  .map(
    (id) => `  ${id}:
    title: ${id}
    kind: group
    parents: [hub]
  ${id}_a:
    title: ${id} a
    group: ${id}
    parents: [hub]
  ${id}_b:
    title: ${id} b
    group: ${id}
    parents: [${id}_a]
`,
  )
  .join('')}`)
    const wings = groupTints(siblings)
    const ids = ['wing1', 'wing2', 'wing3', 'wing4']
    expect(new Set(ids.map((id) => wings.get(id))).size).toBe(4)
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        expect(apart(wings.get(ids[i])!, wings.get(ids[j])!)).toBeGreaterThan(60)
      }
    }
  })

  test('every group gets its own colour until the palette runs out', () => {
    const many = (count: number) =>
      parseGraph(`nodes:
  seed:
    title: Seed
${Array.from({ length: count }, (_, i) => `  g${i}:
    title: G${i}
    kind: group
${i > 0 ? `    parents: [g${i - 1}]\n` : ''}  g${i}_a:
    title: n
    group: g${i}
    parents: [${i === 0 ? 'seed' : `g${i - 1}_a`}]
`).join('')}`)

    const full = groupTints(many(GROUP_TINTS.length))
    expect(full.size).toBe(GROUP_TINTS.length)
    expect(new Set(full.values()).size).toBe(GROUP_TINTS.length)

    // Past the palette a colour has to come round again — but never onto a neighbour.
    const over = many(GROUP_TINTS.length + 3)
    const tints = groupTints(over)
    expect(new Set(tints.values()).size).toBe(GROUP_TINTS.length)
    for (const n of Object.values(over.nodes)) {
      for (const p of n.parents) {
        const a = tints.get(n.id)
        const b = tints.get(p)
        if (a && b) expect(a).not.toBe(b)
      }
    }
  })

  // The map's scheme: a subregion wears its top-level group's colour and is told apart from
  // its siblings by hatching angle instead.
  const FAMILY_YAML = `nodes:
  hub:
    title: Hub
  fam1:
    title: Fam1
    kind: group
  fam2:
    title: Fam2
    kind: group
${['a', 'b', 'c'].map((s) => `  sub_${s}:
    title: Sub ${s}
    kind: group
    group: fam1
  leaf_${s}:
    title: Leaf ${s}
    group: sub_${s}
    parents: [hub]
`).join('')}  deep:
    title: Deep
    kind: group
    group: sub_a
  leaf_deep:
    title: Leaf deep
    group: deep
    parents: [leaf_a]
  leaf_f2:
    title: Leaf f2
    group: fam2
    parents: [leaf_b]
`

  test('family tints: nested groups inherit their top-level colour, families stay apart', () => {
    const g = parseGraph(FAMILY_YAML)
    const tints = familyTints(g)
    for (const id of ['sub_a', 'sub_b', 'sub_c', 'deep']) expect(tints.get(id)).toBe(tints.get('fam1'))
    expect(tints.get('fam2')).not.toBe(tints.get('fam1'))
    // Only top-level groups spend palette entries, so the second family still gets the
    // second colour rather than one pushed down the list by fam1's subgroups.
    expect(tints.get('fam1')).toBe(GROUP_TINTS[0])
    expect(familyTints(g, GROUP_TINTS[0]).get('sub_b')).not.toBe(GROUP_TINTS[0])
  })

  test('hatch angles: siblings differ, never the parent\'s, top-level groups get none', () => {
    const g = parseGraph(FAMILY_YAML)
    const angles = groupHatchAngles(g)
    expect(angles.has('fam1')).toBe(false)
    expect(angles.has('fam2')).toBe(false)
    const subs = ['sub_a', 'sub_b', 'sub_c'].map((id) => angles.get(id))
    expect(subs).toEqual(HATCH_ANGLES.slice(0, 3))
    // `deep` sits inside sub_a, and its cousins sub_b/sub_c hold the next two angles, so it
    // takes the first one nobody in the family has used yet.
    expect(angles.get('deep')).not.toBe(angles.get('sub_a'))
    expect(angles.get('deep')).toBe(HATCH_ANGLES[3])
    expect(groupHatchAngles(parseGraph(FAMILY_YAML))).toEqual(angles)
  })
})

test.describe('Groups: layout keeps boxes clean', () => {
  // Adversarial: group members interleaved with ungrouped nodes and a second group,
  // plus a nested group and a long intra-group edge (dummy chain).
  const ADVERSARIAL = `nodes:
  root:
    title: Root
  a1:
    title: A1
    group: ga
    parents: [root]
  x1:
    title: X1
    parents: [root]
  a2:
    title: A2
    group: ga
    parents: [root]
  x2:
    title: X2
    parents: [root]
  b1:
    title: B1
    group: gb
    parents: [root]
  a3:
    title: A3
    group: ga
    parents: [root]
  b2:
    title: B2
    group: gb
    parents: [root]
  ga:
    title: GA
    kind: group
  gb:
    title: GB
    kind: group
  inner:
    title: Inner
    kind: group
    group: ga
  a4:
    title: A4
    group: inner
    parents: [a1]
  a5:
    title: A5
    group: inner
    parents: [a1]
  deep:
    title: Deep
    group: ga
    parents: [root]
  a6:
    title: A6
    group: ga
    parents: [a4, deep]
  end:
    title: End
    parents: [a6, b2, x2]
`

  // Blob semantics: a group renders as a per-row hugging blob (GraphView boxBlobs),
  // so the guarantee is per row — foreign nodes stay clear of each member run, and
  // sibling runs never overlap. CLEAR mirrors the blob's horizontal pad for an
  // outermost group with one nesting tier: NODE_RADIUS + 26 + 18.
  const CLEAR = 64

  function runsByRow(members: string[], pos: Map<string, { x: number; y: number }>) {
    const rows = new Map<number, { min: number; max: number }>()
    for (const m of members) {
      const p = pos.get(m)
      if (!p) continue
      const r = rows.get(p.y)
      if (!r) rows.set(p.y, { min: p.x, max: p.x })
      else {
        r.min = Math.min(r.min, p.x)
        r.max = Math.max(r.max, p.x)
      }
    }
    return rows
  }

  // Tests against streamsAlgorithm directly, not the (lattice-only) ALGORITHMS registry:
  // lattice bakes a -45deg rotation into node coordinates, so members of the same depth no
  // longer share a rendered y — GraphView's boxBlobs (which groups by rendered y to draw the
  // per-row hugging blob) degrades to a less clean outline for grouped nodes under lattice.
  // Known limitation, not yet fixed — see squareLattice.ts. Streams is still the engine
  // lattice's rotation is built on, so its own row/blob placement is still worth guarding.
  {
    const algoId = 'streams'
    test(`${algoId}: blobs hug clean member runs, siblings disjoint per row`, () => {
      const g = parseGraph(ADVERSARIAL)
      const vm = deriveViewGraph(g, new Set())
      const algo = streamsAlgorithm
      const result = algo.layout(vm.graph, algo.defaults as never)
      const pos = new Map(result.layoutNodes.map((n) => [n.id, { x: n.x, y: n.y }]))

      const gaMembers = vm.boxes.find((b) => b.groupId === 'ga')!.memberIds
      const gbMembers = vm.boxes.find((b) => b.groupId === 'gb')!.memberIds
      const gaRuns = runsByRow(gaMembers, pos)
      const gbRuns = runsByRow(gbMembers, pos)

      // No foreign node center inside a group's padded run on any of its member rows
      for (const n of result.layoutNodes) {
        for (const [runs, members, name] of [
          [gaRuns, gaMembers, 'ga'],
          [gbRuns, gbMembers, 'gb'],
        ] as const) {
          if (members.includes(n.id)) continue
          const run = runs.get(n.y)
          if (!run) continue
          const inside = n.x > run.min - CLEAR && n.x < run.max + CLEAR
          expect(inside, `${algoId}: node ${n.id} sits inside ${name}'s run on its row`).toBe(false)
        }
      }

      // Sibling runs on a shared row must not overlap (padded)
      for (const [y, ga] of gaRuns) {
        const gb = gbRuns.get(y)
        if (!gb) continue
        const disjoint = ga.max + CLEAR <= gb.min - CLEAR || gb.max + CLEAR <= ga.min - CLEAR
        expect(disjoint, `${algoId}: ga and gb runs overlap on row ${y}`).toBe(true)
      }

      // Sibling groups keep ONE left-right order across all rows (else blobs interleave)
      const sides = new Set<string>()
      for (const [y, ga] of gaRuns) {
        const gb = gbRuns.get(y)
        if (gb) sides.add(ga.min < gb.min ? 'ga-left' : 'gb-left')
      }
      expect(sides.size, `${algoId}: sibling groups swap sides between rows`).toBeLessThanOrEqual(1)
    })
  }

  // Same lattice caveat as above — this also groups by rendered row (y).
  {
    const algoId = 'streams'
    test(`${algoId}: collapsed pills reserve their rendered width`, () => {
      const g = parseGraph(ADVERSARIAL)
      const vm = deriveViewGraph(g, new Set(['ga', 'gb']))
      const algo = streamsAlgorithm
      const result = algo.layout(vm.graph, algo.defaults as never)

      // Rendered half-width: collapsed groups size to their label, plain nodes to their
      // radius. Mirrors GraphView's groupLabel/groupLabelWidth maths.
      const halfOf = (id: string) => {
        const n = vm.graph.nodes[id]
        const count = vm.pillCounts.get(id)
        if (n === undefined || count === undefined) return 20
        const label = `${n.emoji ? n.emoji + ' ' : ''}${n.shortTitle}`
        return (label.length * 7 + 10) / 2
      }

      const rows = new Map<number, { id: string; x: number }[]>()
      for (const n of result.layoutNodes) {
        const r = rows.get(n.y) ?? []
        r.push({ id: n.id, x: n.x })
        rows.set(n.y, r)
      }
      for (const r of rows.values()) {
        r.sort((a, b) => a.x - b.x)
        for (let i = 1; i < r.length; i++) {
          const need = halfOf(r[i - 1].id) + halfOf(r[i].id) + 8
          expect(
            r[i].x - r[i - 1].x,
            `${algoId}: ${r[i - 1].id} and ${r[i].id} overlap on their row`,
          ).toBeGreaterThanOrEqual(need)
        }
      }
    })
  }

  test('grouped nodes land in one packed component even without connecting edges', () => {
    // "solo" shares a group with the main cluster but has no edges at all.
    const g = parseGraph(`nodes:
  root:
    title: Root
  a1:
    title: A1
    group: ga
    parents: [root]
  solo:
    title: Solo
    group: ga
  ga:
    title: GA
    kind: group
`)
    const vm = deriveViewGraph(g, new Set())
    const comps = splitIntoComponents(vm.graph)
    expect(comps).toHaveLength(1)
  })

  test('linked groups land in one component and layout in DAG depth order even without member edges', () => {
    const g = parseGraph(`nodes:
  g_parent:
    title: Parent Group
    kind: group
  p1:
    title: P1
    group: g_parent
  p2:
    title: P2
    group: g_parent
    parents: [p1]

  g_child:
    title: Child Group
    kind: group
    parents: [g_parent]
  c1:
    title: C1
    group: g_child
  c2:
    title: C2
    group: g_child
    parents: [c1]
`)
    const vm = deriveViewGraph(g, new Set())
    const comps = splitIntoComponents(vm.graph)
    expect(comps).toHaveLength(1)

    // Child group nodes must have strictly greater depth than parent group nodes
    const maxParentDepth = Math.max(vm.graph.nodes.p1.depth, vm.graph.nodes.p2.depth)
    const minChildDepth = Math.min(vm.graph.nodes.c1.depth, vm.graph.nodes.c2.depth)
    expect(minChildDepth).toBeGreaterThan(maxParentDepth)

    // And in the actual active layout, child group sits below parent group in DAG flow
    const layout = computeActiveLayout(vm.graph)
    const pos = new Map(layout.layoutNodes.map((n) => [n.id, n]))
    const pCenter = (pos.get('p1')!.y + pos.get('p2')!.y) / 2
    const cCenter = (pos.get('c1')!.y + pos.get('c2')!.y) / 2
    expect(cCenter).toBeGreaterThan(pCenter)
  })

  test('sibling groups obey group order hint', () => {
    const g = parseGraph(`nodes:
  root:
    title: Root
  g_left:
    title: Left Group
    kind: group
    order: 1
  l1:
    title: L1
    group: g_left
    parents: [root]
  g_right:
    title: Right Group
    kind: group
    order: 2
  r1:
    title: R1
    group: g_right
    parents: [root]
`)
    const vm = deriveViewGraph(g, new Set())
    expect(vm.graph.nodes.l1.order).toBe(1)
    expect(vm.graph.nodes.r1.order).toBe(2)

    // In detangled, order sets temporal layer: order: 1 appears above order: 2
    const result = streamsAlgorithm.layout(vm.graph, streamsAlgorithm.defaults as never)
    const pos = new Map(result.layoutNodes.map((n) => [n.id, n]))
    expect(pos.get('l1')!.y).toBeLessThan(pos.get('r1')!.y)
  })
})
