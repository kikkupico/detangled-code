import { expect, test } from './fixtures'
import { computeSilhouette } from '../src/algorithms/silhouette'
import { parseGraph } from '../src/parseGraph'

// The trace samples a grid with a fixed number of cells, so the longer a graph is, the
// fewer each of its dots gets. Too few, and a row of dots came out as a thin spike.
test('a long graph keeps the outline of its dots on the overview', () => {
  const nodes = Array.from({ length: 150 }, (_, i) => `  n${i}:\n    title: N${i}\n    content: x\n`
    + (i > 0 ? `    parents: [n${i - 1}]\n` : ''))
  const { path } = computeSilhouette(parseGraph(`nodes:\n${nodes.join('')}`))
  // Both sides of the row bulge at every dot, which takes at least a curve each.
  expect(path.match(/Q/g)?.length ?? 0).toBeGreaterThan(300)
})
