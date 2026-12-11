import { test, expect } from './fixtures'
import { parseGraph } from '../src/parseGraph'
import { defaultTourId, tourReadingOrder, tourStops } from '../src/tours'

// Groups and tours: the reading column is a flat list of a graph's content, so a group is
// never a section of it, wherever a tour names one. Serial for the same reason as
// graphs.test.ts.
test.describe.configure({ mode: 'serial' })

const GROUPED_YAML = `meta:
  version: 2
  title: Grouped tours
  description: A graph whose middle is a phase.
  start: [root]
  tours:
    - title: Cover to Cover
      nodes: [root, phase, inside_a, inside_b, tail]
    - title: The Summary Route
      nodes: [root, phase, tail]
nodes:
  root:
    title: Root Node
    short_title: Root
    content: Where it starts.
    parents: []
  inside_a:
    title: Inside A
    short_title: InsideA
    content: First member of the phase.
    parents: [root]
    group: phase
  inside_b:
    title: Inside B
    short_title: InsideB
    content: Second member of the phase.
    parents: [inside_a]
    group: phase
  tail:
    title: Tail Node
    short_title: Tail
    content: What the phase leads to.
    parents: [inside_b]
  phase:
    title: The Middle Phase
    short_title: Phase
    emoji: "📦"
    kind: group
    content: What the two members add up to.
    parents: []
`

// The same graph with the group missing from its canonical tour — the shape that made
// group headings vanish from author-defined readings.
const GROUPLESS_TOUR_YAML = GROUPED_YAML.replace(
  'nodes: [root, phase, inside_a, inside_b, tail]',
  'nodes: [root, inside_a, inside_b, tail]',
)

test.describe('Groups in tours: a flat column', () => {
  test('a tour that names a group reads as its members, with no heading', () => {
    const g = parseGraph(GROUPED_YAML)
    expect(tourReadingOrder(g, 'custom:0')).toEqual(['root', 'inside_a', 'inside_b', 'tail'])
    expect(tourStops(g, 'custom:0')).toEqual(['root', 'inside_a', 'inside_b', 'tail'])
  })

  test('the full walkthrough leaves groups out too', () => {
    const g = parseGraph(GROUPED_YAML)
    expect(tourReadingOrder(g, 'topological')).not.toContain('phase')
  })

  // The column used to gather a group's members under its heading, so any order came out
  // group by group. Now it is the order as written, however it crosses groups.
  test('an order that weaves in and out of a group is read exactly as written', () => {
    const g = parseGraph(GROUPED_YAML.replace(
      'nodes: [root, phase, inside_a, inside_b, tail]',
      'nodes: [inside_b, root, tail, inside_a]',
    ))
    expect(tourReadingOrder(g, 'custom:0')).toEqual(['inside_b', 'root', 'tail', 'inside_a'])
  })

  test('a tour naming every node but the groups is the one a graph opens on', () => {
    expect(defaultTourId(parseGraph(GROUPLESS_TOUR_YAML))).toBe('custom:0')
  })
})
