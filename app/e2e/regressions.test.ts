import { test, expect } from './fixtures'
import { createGraph, MINIMAL_YAML } from './helpers'

// Faults found by using the viewer, each held down by the way it was found.

/** Three changes in two reading orders that disagree about every place but the middle one. */
const ordered = (title: string) => `meta:
  title: "${title}"
  tours:
    - { title: "Bottom up", nodes: [a, b, c] }
    - { title: "Top down", nodes: [c, b, a] }
nodes:
  a: { title: "First thing", content: "One.${' More.'.repeat(80)}" }
  b: { title: "Second thing", content: "Two.${' More.'.repeat(80)}", parents: [a] }
  c: { title: "Third thing", content: "Three.${' More.'.repeat(80)}", parents: [b] }
`

const ringed = (title: string) => `meta:
  title: "${title}"
nodes:
  one: { title: "function one", content: "Changed." }
  two: { title: "function two", content: "Changed.", parents: [one] }
reach:
  capped: false
  places:
    - { id: r1, ring: 1, path: "src/x/a.ts", line: 3, in: "useOne", uses: [one], code: "one()" }
`

const openDrawer = (page: import('@playwright/test').Page) => page.getByRole('button', { name: 'Open your library' }).click()

test('the reading position counts along the order the column shows, on the next graph too', async ({ page }) => {
  await createGraph(page, ordered('Graph A'))
  await createGraph(page, ordered('Graph B'))
  await page.locator('.header-tour-selector-btn').first().click()
  await page.getByRole('button', { name: 'Top down' }).click()
  await openDrawer(page)
  await page.locator('.map-menu-item', { hasText: 'Graph A' }).click()
  await expect(page.locator('.map-details-title')).toHaveText('Graph A')
  await expect(page.locator('.header-tour-selector-name').first()).toHaveText('Top down')
  const first = page.locator('.map-details-section').first()
  await expect(first).toHaveAttribute('data-node-id', 'c')
  await page.goto(page.url().replace(/(#g\/[^/]+).*/, '$1/c'))
  await expect(page.locator('.map-details-bar-position')).toHaveText(' · 1 of 3')
})

test('nothing stays lit under a pointer that has left the map', async ({ page }) => {
  await createGraph(page, MINIMAL_YAML)
  await page.goto(page.url().replace(/(#g\/[^/]+).*/, '$1/root'))
  await page.waitForTimeout(1200) // the camera's flight
  const box = (await page.locator('.map-node[data-node-id="child"] .map-node-core').boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  const lit = page.locator('.map-node--hovered, .map-group-blob--hovered, .map-blob-outline--hovered')
  await expect(lit).toHaveCount(1)
  // In one step, as a quick hand does it: no move over open ground on the way.
  await page.mouse.move(200, 400)
  await expect(lit).toHaveCount(0)
  await page.getByRole('button', { name: 'Zoom in' }).evaluate((b: HTMLElement) => b.click())
  await page.waitForTimeout(700)
  await expect(lit).toHaveCount(0)
})

test('only the main button moves the map or picks from it', async ({ page }) => {
  await createGraph(page, MINIMAL_YAML)
  await page.goto(page.url().replace(/(#g\/[^/]+).*/, '$1/root'))
  await page.waitForTimeout(1200) // the camera's flight
  const world = page.locator('.map-world')
  const before = await world.getAttribute('transform')
  const url = page.url()
  await page.mouse.move(1000, 660)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(1080, 600, { steps: 4 })
  await page.waitForTimeout(100)
  expect(await world.getAttribute('transform')).toBe(before)
  await page.mouse.up({ button: 'right' })
  const child = (await page.locator('.map-node[data-node-id="child"] .map-node-core').boundingBox())!
  await page.mouse.click(child.x + child.width / 2, child.y + child.height / 2, { button: 'right' })
  await page.waitForTimeout(300)
  expect(page.url()).toBe(url)
})

test('search results can be walked and picked without a mouse', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 })
  const nodes = Array.from({ length: 12 }, (_, i) => `  n${i}: { title: "Reader ${i}", content: "x" }`).join('\n')
  await createGraph(page, `meta: { title: "Long list" }\nnodes:\n${nodes}\n`)
  const input = page.locator('.map-search input')
  await input.fill('reader')
  await expect(page.locator('.map-search-hit')).toHaveCount(10)
  for (let i = 0; i < 9; i++) await input.press('ArrowDown')
  const last = page.locator('.map-search-hit').last()
  await expect(last).toHaveAttribute('aria-selected', 'true')
  await expect(input).toHaveAttribute('aria-activedescendant', (await last.getAttribute('id'))!)
  const list = (await page.locator('.map-search-results').boundingBox())!
  const row = (await last.boundingBox())!
  expect(row.y + row.height).toBeLessThanOrEqual(list.y + list.height + 1)
  // Tabbed to rather than arrowed to, a result is a button like any other.
  await page.locator('.map-search-hit').nth(3).focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#g\/[^/]+\/n\d+$/)
})

test('fit goes to the graph last opened, and never to one that has been removed', async ({ page }) => {
  await createGraph(page, ordered('Graph A'))
  await page.route('**/api/local/remove', (r) => r.fulfill({ json: {} }))
  await createGraph(page, ordered('Graph B'))
  const world = page.locator('.map-world')
  // Graph A leads the list, and Graph B is the one that was opened.
  const at = async () => { await page.waitForTimeout(1200); return world.getAttribute('transform') }
  const whole = page.getByRole('button', { name: 'Show all graphs' })
  const fit = page.getByRole('button', { name: 'Fit to screen' })
  await whole.click()
  await at()
  await fit.click()
  await at()
  const near = await page.locator('.map-blob', { has: page.locator('title', { hasText: 'Graph B' }) }).locator('.map-blob-outline').first().boundingBox()
  expect(Math.abs(near!.x + near!.width / 2 - page.viewportSize()!.width / 2)).toBeLessThan(20)
  await whole.click()
  await openDrawer(page)
  await page.getByRole('button', { name: 'Remove Graph B from your library' }).click()
  await page.keyboard.press('Escape')
  const before = await at()
  await fit.click()
  expect(await at()).not.toBe(before)
})

test('the camera leaves no room for a panel that is put away', async ({ page }) => {
  await createGraph(page, ringed('Rings'))
  await page.getByRole('button', { name: 'Collapse the reading panel' }).click()
  await page.getByRole('button', { name: 'Code this change reaches' }).click()
  await page.waitForTimeout(1200)
  const rings = (await page.locator('.map-ring-slice').first().boundingBox())!
  expect(Math.abs(rings.x + rings.width / 2 - page.viewportSize()!.width / 2)).toBeLessThan(20)
})

test('a ring slice picked in one graph does not open the same folder in the next', async ({ page }) => {
  await createGraph(page, ringed('Rings A'))
  await createGraph(page, ringed('Rings B'))
  await page.getByRole('button', { name: 'Code this change reaches' }).click()
  await page.waitForTimeout(1200)
  const box = (await page.locator('.map-ring-slice').first().boundingBox())!
  await page.mouse.click(box.x + 12, box.y + box.height / 2)
  await expect(page.locator('.map-ring-card')).toHaveCount(1)
  await openDrawer(page)
  await page.locator('.map-menu-item', { hasText: 'Rings A' }).click()
  await expect(page.locator('.map-details-title')).toHaveText('Rings A')
  await expect(page.locator('.map-ring-slice')).toHaveCount(1)
  await expect(page.locator('.map-ring-card')).toHaveCount(0)
})

test('every map control is on a short phone, above the sheet', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 560 })
  await createGraph(page, ringed('Rings'))
  await expect(page.locator('.map-control-btn')).toHaveCount(5)
  await page.waitForTimeout(500) // the corner slides up with the sheet
  for (const b of await page.locator('.map-control-btn').all()) await expect(b).toBeInViewport({ ratio: 1 })
})

test('the viewer works where the browser refuses storage', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('denied', 'SecurityError') } })
  })
  await createGraph(page, MINIMAL_YAML)
  await expect(page.locator('.map-details-section')).toHaveCount(2)
})

test('the drawer takes the keyboard when it opens and gives it back when it closes', async ({ page }) => {
  await createGraph(page, MINIMAL_YAML)
  const menu = page.getByRole('button', { name: 'Open your library' })
  await menu.focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.map-menu')).toBeFocused()
  await page.keyboard.press('Tab')
  expect(await page.evaluate(() => !!document.activeElement?.closest('.map-menu'))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(menu).toBeFocused()
})

test('the drawer asks for your pull requests again after a failure', async ({ page }) => {
  let loggedIn = false
  await page.route('**/api/prs/status', (r) => r.fulfill({ json: loggedIn ? { state: 'ok', login: 'me' } : { state: 'logged-out' } }))
  await page.route('**/api/prs?list=*', (r) => r.fulfill({ json: { prs: [] } }))
  await createGraph(page, MINIMAL_YAML)
  await openDrawer(page)
  await expect(page.locator('.map-menu')).toContainText('gh auth login')
  await page.keyboard.press('Escape')
  loggedIn = true
  await openDrawer(page)
  await expect(page.locator('.map-menu')).toContainText('Your pull requests')
  await expect(page.locator('.map-menu')).not.toContainText('gh auth login')
})

test('one pull request arriving leaves the line about another still being analysed', async ({ page }) => {
  await createGraph(page, MINIMAL_YAML)
  let finish = () => {}
  const held = new Promise<void>((done) => { finish = done })
  await page.route('**/api/prs/graph', async (r) => {
    const { number } = r.request().postDataJSON() as { number: number }
    if (number === 2) await held
    await r.fulfill({ json: { id: `pr-a-b-${number}`, title: `PR ${number}`, yaml: MINIMAL_YAML } })
  })
  const input = page.locator('.map-search input')
  for (const n of [1, 2]) {
    // The second is asked for while the first is on its way.
    await input.fill(`a/b#${n}`)
    await input.press('Enter')
  }
  await expect(page).toHaveURL(/#g\/pr-a-b-1/)
  await expect(page.locator('.map-pr-status')).toContainText('a/b#2')
  finish()
  await expect(page).toHaveURL(/#g\/pr-a-b-2/)
  await expect(page.locator('.map-pr-status')).toHaveCount(0)
})
