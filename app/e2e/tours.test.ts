import { test, expect } from './fixtures'
import { createGraph } from './helpers'
import { parseGraph } from '../src/parseGraph'
import { defaultTourId, tourReadingOrder, tourStops } from '../src/tours'

// Playable tours in the combined view: header pill swap (tour selector in, layout to the
// kebab), the divider transport's play/step/stop flows, and collapsed-group stop skipping.
// The transport is a permanent fixture now, so its presence is never the assertion — its
// position readout and the canvas spotlight are.
// Serial like the other browser suites (Miniflare dev-mode load sensitivity).
test.describe.configure({ mode: 'serial' })

const TOUR_YAML = `meta:
  title: Tour test graph
  start: [alpha]
nodes:
  alpha:
    title: Alpha
    emoji: "🅰️"
    content: First stop content.
  beta:
    title: Beta
    emoji: "🅱️"
    content: Second stop content.
    parents: [alpha]
  gamma:
    title: Gamma
    emoji: "🌀"
    content: Third stop content.
    parents: [beta]
`

test.beforeEach(async ({ page }) => {
  // Instant camera flights: centerOnNode/fitAll resolve without a tween, so steps
  // are deterministic and nothing races the 2.5s auto-advance timer.
  await page.emulateMedia({ reducedMotion: 'reduce' })
})

test.describe('Graph-mode header controls', () => {
  test('center pill is the tour selector, and there is no layout choice to make', async ({ page }) => {
    await createGraph(page, TOUR_YAML)

    // Graph mode shows the tour selector (default strategy), not "Lattice Layout"
    const pill = page.locator('.header-tour-selector-btn')
    await expect(pill).toContainText('Full walkthrough')
    await expect(pill).not.toContainText('Layout')

    // Lattice is the only layout — no Layout choice anywhere in the header.
    await expect(page.locator('.header-menu-item--submenu', { hasText: 'Layout' })).toHaveCount(0)
  })
})

test.describe('One order for the column and the transport', () => {
  // A group whose members are scattered through the topological sequence, plus an
  // authored tour that covers only part of the graph. Both of the ways the two used to
  // disagree live in this one graph.
  const ORDERING_YAML = `meta:
  title: Ordering
  tours:
    - title: "The short way"
      nodes: [beta, intro]
nodes:
  intro: { title: Intro, content: x }
  core: { title: Core, kind: group, parents: [intro] }
  alpha: { title: Alpha, group: core, parents: [intro], content: x }
  beta: { title: Beta, group: core, parents: [alpha], content: x }
  outside: { title: Outside, parents: [intro], content: x }
  end: { title: End, parents: [beta, outside], content: x }
`

  // The transport and the column once walked different sequences, so a group's heading
  // sat at one position in the column and another on the transport. Both are this list.
  test('a tour that covers the graph gives the column and the transport the same list', () => {
    const g = parseGraph(ORDERING_YAML)
    expect(tourStops(g, 'topological')).toEqual(tourReadingOrder(g, 'topological'))
    expect(tourReadingOrder(g, 'topological')).not.toContain('core')
  })

  // A partial tour reorders the column; it does not delete sections from it. The panel is
  // the graph's whole text whatever route is loaded.
  test('a partial tour still leaves the whole graph in the column, in its own order', () => {
    const g = parseGraph(ORDERING_YAML)
    const order = tourReadingOrder(g, 'custom:0')
    expect([...order].sort()).toEqual(['alpha', 'beta', 'end', 'intro', 'outside'])

    // Its stops are its own two, not all five — a readout of "1 / 6" would describe a
    // route the reader did not pick.
    const stops = tourStops(g, 'custom:0')
    expect(stops).toEqual(['beta', 'intro'])

    // But in the column's order, so stepping forward always moves DOWN the column.
    const at = stops.map((id) => order.indexOf(id))
    expect(at).toEqual([...at].sort((a, b) => a - b))
  })

  // The transport used to open on tours[0] whatever that was. Here tours[0] is a
  // two-stop route, so it opened on "1 / 2" beside a column of six sections.
  test('a graph opens on a tour that covers it, not merely on the first authored one', () => {
    expect(defaultTourId(parseGraph(ORDERING_YAML))).toBe('topological')
  })
})
