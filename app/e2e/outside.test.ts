import { test, expect } from './fixtures'
import { parseGraph } from '../src/parseGraph'
import { createGraph } from './helpers'

// What uses a change from outside it: counts per sort, which open into the lines themselves.
const YAML = `meta:
  version: 2
  title: Outside test
  change:
    label: a/b#1
    base: "${'1'.repeat(40)}"
    head: "${'2'.repeat(40)}"
    repo: a/b
    number: 1
    files: []
nodes:
  used:
    title: function used
    content: Changed.
    outside: { use: 3, type: 1, test: 0 }
    outside_uses:
      - { as: use, rel: calls, path: "src/a b.ts", line: 7, in: "caller", code: "return used(<b>1</b>)" }
      - { as: type, rel: uses-type, path: "src/t.ts", line: 2, code: "type T = used" }
      - { as: nonsense, path: "x", line: 1 }
      - { as: use, line: 1 }
  unused:
    title: function unused
    content: Changed.
    outside: { use: 0, type: 0, test: 0 }
  gone:
    title: function gone
    content: Deleted.
    outside: { use: 1, type: 0, test: 0, deleted: true }
    outside_uses:
      - { as: use, rel: calls, path: "src/late.ts", line: 4, code: "gone()" }
  plain:
    title: function plain
    content: Not looked for.
`

test('outside uses: malformed entries are dropped, and a count is never less than its list', () => {
  const g = parseGraph(YAML)
  expect(g.nodes.used.outside?.counts).toEqual({ use: 3, type: 1, test: 0 })
  expect(g.nodes.used.outside?.uses.map((u) => u.path)).toEqual(['src/a b.ts', 'src/t.ts'])
  expect(g.nodes.gone.outside?.deleted).toBe(true)
  expect(g.nodes.plain.outside).toBeUndefined()
  const odd = parseGraph('meta: { title: x }\nnodes:\n  a:\n    title: a\n    outside: { use: -4, type: many }\n    outside_uses: 3\n  b:\n    title: b\n    outside: 5\n')
  expect(odd.nodes.a.outside).toEqual({ counts: { use: 0, type: 0, test: 0 }, uses: [], deleted: false, capped: false })
  expect(odd.nodes.b.outside).toBeUndefined()
})

test('outside uses: the panel counts them, and opens to the lines on GitHub', async ({ page }) => {
  await createGraph(page, YAML)
  const section = (id: string) => page.locator(`[data-node-id="${id}"]`)
  const used = section('used').locator('.outside-uses')
  await expect(used).toContainText('Used in 3 places')
  await expect(used.locator('.outside-list')).toHaveCount(0)
  await used.getByRole('button', { name: 'Used in 3 places' }).click()
  await expect(used.locator('.outside-list')).toContainText('caller')
  await expect(used.locator('.outside-list code')).toHaveText('return used(<b>1</b>)')
  await expect(used.locator('.outside-more')).toHaveText('and 2 more')
  await expect(used.locator('a.outside-path')).toHaveAttribute('href', `https://github.com/a/b/blob/${'2'.repeat(40)}/src/a%20b.ts#L7`)
  await expect(used.getByRole('button', { name: 'Only named in 1 place' })).toBeVisible()
  await expect(section('unused').locator('.outside-uses')).toContainText('No uses found')
  await expect(section('gone').locator('.outside-warning')).toBeVisible()
  await expect(section('plain').locator('.outside-uses')).toHaveCount(0)
})
