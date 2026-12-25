import { test, expect } from './fixtures'
import { parseGraph } from '../src/parseGraph'
import { createGraph } from './helpers'

// The code a change reaches, drawn as rings around its graph once they are asked for.
const YAML = `meta:
  version: 2
  title: Rings test
  change:
    label: a/b#1
    base: "${'1'.repeat(40)}"
    head: "${'2'.repeat(40)}"
    repo: a/b
    number: 1
    files: []
nodes:
  one:
    title: function one
    content: Changed.
  two:
    title: function two
    content: Changed.
    parents: [one]
reach:
  capped: false
  places:
    - { id: r1, ring: 1, path: "src/x/a.ts", line: 3, in: "useOne", uses: [one], code: "one(<i>)" }
    - { id: r2, ring: 1, path: "src/y/b.ts", line: 4, in: "useTwo", uses: [two], code: "two()" }
    - { id: r3, ring: 2, path: "src/z/c.ts", line: 5, in: "outer", uses: [r1], code: "useOne()" }
    - { id: r4, ring: 2, path: "src/z/d.ts", line: 5, uses: [one, missing], code: "skips a ring" }
    - { id: r5, ring: 9, path: "src/z/e.ts", line: 5, uses: [one] }
    - { id: r1, ring: 1, path: "src/twice.ts", line: 1, uses: [one] }
    - { id: r6, ring: 1, line: 1, uses: [one] }
`

test('rings: a place that hangs off nothing, or is malformed, is dropped', () => {
  expect(parseGraph(YAML).reach?.places.map((p) => `${p.id} ${p.path}`)).toEqual(['r1 src/x/a.ts', 'r2 src/y/b.ts', 'r3 src/z/c.ts'])
  expect(parseGraph('meta: { title: x }\nnodes: { a: { title: a } }\nreach: 4\n').reach).toBeUndefined()
  expect(parseGraph('meta: { title: x }\nnodes: { a: { title: a } }\n').reach).toBeUndefined()
})

test('rings: off until asked for, and they leave the graph where it is', async ({ page }) => {
  await createGraph(page, YAML)
  const toggle = page.getByRole('button', { name: 'Code this change reaches' })
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.map-ring-slice')).toHaveCount(0)
  const outline = page.locator('.map-blob--selected .map-blob-outline').first()
  const before = await outline.getAttribute('d')
  await toggle.click()
  await expect(page.locator('.map-ring-slice')).toHaveCount(3)
  expect(await outline.getAttribute('d')).toBe(before)
  await toggle.click()
  await expect(page.locator('.map-ring-slice')).toHaveCount(0)
})

test('rings: a change lights only its own way out, and a slice opens to its lines', async ({ page }) => {
  await createGraph(page, YAML)
  await page.getByRole('button', { name: 'Code this change reaches' }).click()
  await page.goto(page.url().replace(/#g\/([^/]+).*/, '#g/$1/two'))
  await expect(page.locator('.map-ring-slice--off')).toHaveCount(2)
  await expect(page.locator('.map-ring-link')).toHaveCount(1)
  await page.goto(page.url().replace(/two$/, 'one'))
  await expect(page.locator('.map-ring-slice--off')).toHaveCount(1)
  await expect(page.locator('.map-ring-link')).toHaveCount(2)
  await page.waitForTimeout(1200) // the camera's flight
  const box = (await page.locator('.map-ring-slice[data-ring="2"]').boundingBox())!
  // The only folder of its ring, so it goes all the way round: its left edge, half way down.
  await page.mouse.click(box.x + 12, box.y + box.height / 2)
  const card = page.locator('.map-ring-card')
  await expect(card).toContainText('One step further')
  await expect(card).toContainText('outer')
  await expect(card.locator('a')).toHaveAttribute('href', `https://github.com/a/b/blob/${'2'.repeat(40)}/src/z/c.ts#L5`)
  await card.getByRole('button', { name: 'Close this list' }).click()
  await expect(card).toHaveCount(0)
})

test('rings: the graph is still there to click inside them', async ({ page }) => {
  await createGraph(page, YAML)
  await page.getByRole('button', { name: 'Code this change reaches' }).click()
  await page.waitForTimeout(1200)
  const box = (await page.locator('.map-blob--selected .map-blob-outline').first().boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.locator('.map-ring-card')).toHaveCount(0)
  await expect(page.locator('.map-ring-slice')).toHaveCount(3)
})

const SIZED = YAML.replace('reach:\n', 'reach:\n  files: 40\n')

test('rings: the size of the codebase is read, unless it is less than what is reached', () => {
  expect(parseGraph(SIZED).reach?.files).toBe(40)
  expect(parseGraph(YAML).reach?.files).toBeUndefined()
  expect(parseGraph(YAML.replace('reach:\n', 'reach:\n  files: 2\n')).reach?.files).toBeUndefined()
})

test('rings: the whole ring is grey, and a sector is as wide as its share of the codebase', async ({ page }) => {
  await createGraph(page, SIZED)
  await page.getByRole('button', { name: 'Code this change reaches' }).click()
  await expect(page.locator('.map-ring')).toHaveCount(2)
  await expect(page.locator('.map-ring-slice')).toHaveCount(3)
  // By area: the outer ring is reached in one file of 40.
  const area = (selector: string) => page.locator(selector).evaluate((el) => {
    const path = el as SVGPathElement
    // Each closed part on its own; a full ring is its outside less its inside.
    const parts = path.getAttribute('d')!.split('Z').filter(Boolean).map((part) => {
      const pts = part.slice(1).split('L').map((p) => p.trim().split(' ').map(Number))
      return Math.abs(pts.reduce((sum, [x, y], i) => { const [u, v] = pts[(i + 1) % pts.length]; return sum + x * v - u * y }, 0)) / 2
    })
    return parts.length > 1 ? Math.abs(parts[0] - parts[1]) : parts[0]
  })
  const share = (await area('.map-ring-slice[data-ring="2"]')) / (await area('.map-ring >> nth=1'))
  expect(share).toBeGreaterThan(0.018)
  expect(share).toBeLessThan(0.032)
})

test('rings: the grey round a sector opens it, and says its share', async ({ page }) => {
  await createGraph(page, SIZED)
  await page.getByRole('button', { name: 'Code this change reaches' }).click()
  await page.waitForTimeout(1200) // the camera's flight
  const box = (await page.locator('.map-ring >> nth=1').boundingBox())!
  await page.mouse.click(box.x + 12, box.y + box.height / 2)
  await expect(page.locator('.map-ring-card')).toContainText("1 of the codebase's 40 code files")
})

test('rings: a track goes round in the gaps, over no ring, and both fade outwards', async ({ page }) => {
  await createGraph(page, SIZED)
  await page.getByRole('button', { name: 'Code this change reaches' }).click()
  await page.goto(page.url().replace(/#g\/([^/]+).*/, '#g/$1/one'))
  await expect(page.locator('.map-ring-link')).toHaveCount(2)
  const over = await page.locator('.map-ring-link').evaluateAll((links) => {
    const rings = [...document.querySelectorAll<SVGPathElement>('.map-ring')]
    return (links as SVGPathElement[]).map((l) => {
      const length = l.getTotalLength()
      // Short of its ends, which are on the edges of the sectors it joins.
      return Array.from({ length: 99 }, (_, i) => l.getPointAtLength((length * (i + 1)) / 100))
        .filter((p) => rings.some((r) => r.isPointInFill(p))).length
    })
  })
  expect(over).toEqual([0, 0])
  const fades = await page.locator('.map-ring').evaluateAll((rings) => rings.map((r) => Number(r.getAttribute('fill-opacity'))))
  expect(fades[0]).toBeGreaterThan(fades[1])
})
