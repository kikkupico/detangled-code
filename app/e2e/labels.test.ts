import { expect, test } from '@playwright/test'
import { createGraph } from './helpers'

// Two folders of one file each, one change in each file: every region has its only node at
// its centre, which is where its name goes when there is no room outside.
const NESTED_YAML = `\
meta:
  title: "Label Test Graph"
  start: [a]
nodes:
  dir_a: { title: "src/alpha/", kind: group, content: "", parents: [] }
  file_a: { title: "alpha-helpers.ts", kind: group, content: "", parents: [], group: dir_a }
  dir_b: { title: "src/beta/", kind: group, content: "", parents: [] }
  file_b: { title: "beta-helpers.ts", kind: group, content: "", parents: [], group: dir_b }
  a: { title: "makeAlpha", emoji: "⚙️", content: "A", parents: [], group: file_a }
  b: { title: "makeBeta", emoji: "⚙️", content: "B", parents: [a], group: file_b }
`

test('region names keep off the nodes and their names', async ({ page }) => {
  await createGraph(page, NESTED_YAML)
  await expect(page.locator('.map-node-label')).toHaveCount(2)
  await expect(page.locator('.map-group-label', { hasText: 'ALPHA-HELPERS.TS' })).toBeVisible()

  await expect.poll(() => page.evaluate(() => {
    const boxes = (selector: string) => [...document.querySelectorAll(selector)].map((e) => {
      const r = e.getBoundingClientRect()
      return { name: e.textContent || 'icon', r }
    })
    // Upright names only: the box round a diagonal one is mostly empty corners.
    const names = boxes('.map-group-label:not([transform])')
    const others = [...boxes('.map-node-label'), ...boxes('.map-node-core')]
    return names.flatMap((n) => others
      // 2px of slack: a text box is taller than its letters.
      .filter((o) => n.r.left < o.r.right - 2 && o.r.left < n.r.right - 2 && n.r.top < o.r.bottom - 2 && o.r.top < n.r.bottom - 2)
      .map((o) => `${n.name} over ${o.name}`))
  })).toEqual([])
})
