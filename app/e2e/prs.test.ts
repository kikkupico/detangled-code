import { test, expect } from './fixtures'
import type { Page } from '@playwright/test'
import { MINIMAL_YAML } from './helpers'
import { parsePrRef } from '../../packages/detangled/src/pr'
import { parseGraph } from '../src/parseGraph'
import { testIds, tourReadingOrder, tourStops } from '../src/tours'

test.describe('Pull requests: references', () => {
  test('URLs and owner/name#N parse; anything else does not', () => {
    expect(parsePrRef('https://github.com/honojs/hono/pull/5693')).toEqual({ repo: 'honojs/hono', number: 5693 })
    expect(parsePrRef('https://github.com/honojs/hono/pull/5693/files#diff-1')).toEqual({ repo: 'honojs/hono', number: 5693 })
    expect(parsePrRef(' trpc/trpc#8236 ')).toEqual({ repo: 'trpc/trpc', number: 8236 })
    for (const page of ['/changes', '/files/0a1b2c3..4d5e6f7', '/commits/0a1b2c3', '/#issuecomment-1', '?diff=split']) {
      expect(parsePrRef(`github.com/honojs/hono/pull/5693${page}`), page).toEqual({ repo: 'honojs/hono', number: 5693 })
    }
    expect(parsePrRef('https://github.com/honojs/hono/issues/1')).toBeNull()
    expect(parsePrRef('trpc/trpc#8236abc')).toBeNull()
    expect(parsePrRef('just words')).toBeNull()
  })
})

const PR_YAML = MINIMAL_YAML.replace('E2E Test Graph', 'Add the widget (acme/lib#7)')

interface Graph { id: string; title: string; yaml: string }

// The CLI's library for each page: what /api/local/graphs serves, newest first. Opening
// a pull request adds to it, as the CLI saves it to disk (packages/detangled/src/library.ts).
const libraries = new WeakMap<Page, Graph[]>()

// The page as `detangled app` serves it: a token in the page, and the API behind it.
async function serveApi(page: Page, gh: object = { state: 'ok', login: 'octo' }) {
  const posted: unknown[] = []
  const library: Graph[] = []
  libraries.set(page, library)
  await page.addInitScript(() => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive') return
      const meta = document.createElement('meta')
      meta.name = 'detangled-token'
      meta.content = 'e2e'
      document.head.append(meta)
    })
  })
  await page.route('**/api/local/graphs', (r) => r.fulfill({ json: { graphs: library } }))
  // Removing keeps what it took, for restoring, as the CLI does while it runs.
  const removed = new Map<string, Graph>()
  await page.route('**/api/local/opened', (r) => r.fulfill({ json: {} }))
  await page.route('**/api/local/remove', async (r) => {
    const { id } = r.request().postDataJSON()
    const at = library.findIndex((g) => g.id === id)
    if (at < 0) return r.fulfill({ status: 404, json: { error: 'no such graph in the library' } })
    removed.set(id, library.splice(at, 1)[0])
    return r.fulfill({ json: {} })
  })
  await page.route('**/api/local/restore', async (r) => {
    library.push(removed.get(r.request().postDataJSON().id)!)
    await r.fulfill({ json: {} })
  })
  await page.route('**/api/prs/status', (r) => r.fulfill({ json: gh }))
  await page.route('**/api/prs?list=review', (r) => r.fulfill({ json: { prs: [] } }))
  await page.route('**/api/prs?list=mine', (r) => r.fulfill({
    json: { prs: [{ repo: 'acme/lib', number: 7, title: 'Add the widget', url: 'https://github.com/acme/lib/pull/7' }] },
  }))
  await page.route('**/api/prs/graph', async (r) => {
    expect(r.request().headers()['x-detangled-token']).toBe('e2e')
    posted.push(r.request().postDataJSON())
    const graph = { id: 'pr-acme-lib-7', title: 'Add the widget (acme/lib#7)', yaml: PR_YAML }
    library.splice(0, library.length, graph, ...library.filter((g) => g.id !== graph.id))
    await r.fulfill({ json: graph })
  })
  return posted
}

// A graph already in the CLI's library. After serveApi, which makes the library.
async function seed(page: Page, id: string, title: string, yaml: string) {
  libraries.get(page)!.push({ id, title, yaml })
}

// A pull request graph as the CLI writes it, with meta.change for the summary.
const CHANGE_YAML = MINIMAL_YAML
  .replace('E2E Test Graph', 'Add the widget (acme/lib#7)')
  .replace('      This is the root node of a test graph.', '      `src/widget.ts:1-4` · +4 −0')
  .replace('      This node depends on root.', '      `src/widget.ts:6-20` · +15 −1')
  .replace('  start: [root]', `  start: [root]
  change:
    label: "acme/lib#7"
    base: "1111111aaaaaaa"
    head: "2222222bbbbbbb"
    repo: "acme/lib"
    number: 7
    url: "https://evil.example/not-this"
    dependencies: 1
    files:
      - { path: "src/widget.ts", status: added, added: 40, removed: 0, decls: 2, role: source, node: child }
      - { path: "src/widget.test.ts", status: added, added: 20, removed: 0, decls: 1, role: test }
      - { path: "README.md", status: modified, added: 3, removed: 1, decls: 0, role: other }`)

// The same graph with two reading orders.
const ORDERED_YAML = CHANGE_YAML.replace('  start: [root]', `  start: [root]
  tours:
    - title: "Bottom up"
      nodes: [root, child]
    - title: "Top down"
      nodes: [child, root]`)

test.describe('Pull requests on the map', () => {
  test('the card links the pull request and sums up its change', async ({ page }) => {
    await serveApi(page)
    await seed(page, 'pr-acme-lib-7', 'Add the widget (acme/lib#7)', CHANGE_YAML)
    await page.goto('/map#g/pr-acme-lib-7')
    const card = page.locator('.map-place-card')
    // The reference moves out of the title and into the link.
    await expect(card.locator('.map-details-title')).toHaveText('Add the widget')
    // Built from repo and number, whatever the file says the URL is.
    await expect(card.locator('a.cs-pr')).toHaveAttribute('href', 'https://github.com/acme/lib/pull/7')
    await expect(card.locator('a.cs-range')).toHaveAttribute('href', 'https://github.com/acme/lib/compare/1111111aaaaaaa...2222222bbbbbbb')
    await expect(card.locator('.cs-totals')).toContainText('+63')
    await expect(card.locator('.cs-totals')).toContainText('2 changes')
    await expect(card.locator('.cs-mix-legend')).toContainText('Source 63%')
    // Its changes, each opening its section.
    await expect(card.locator('.cs-file').first()).toContainText('widget.ts')
    await card.locator('button.cs-file').nth(1).click()
    await expect(page).toHaveURL(/#g\/pr-acme-lib-7\/child$/)
  })

  // The summary lists the changes themselves, in the order the column below reads them,
  // and follows that order when the reader picks another.
  test('the card lists the changes in the reading order', async ({ page }) => {
    await serveApi(page)
    await seed(page, 'pr-acme-lib-7', 'Add the widget (acme/lib#7)', ORDERED_YAML)
    await page.goto('/map#g/pr-acme-lib-7')
    const rows = page.locator('.map-place-card .cs-changes .cs-file')
    await expect(rows).toHaveCount(2)
    // Counted as the list counts: changes, and no file count beside them.
    await expect(page.locator('.map-place-card .cs-totals')).toContainText('2 changes')
    await expect(page.locator('.map-place-card .cs-totals')).not.toContainText('file')
    await expect(rows.nth(0)).toContainText('Root Node')
    await expect(rows.nth(0)).toContainText('widget.ts:1-4')
    await expect(rows.nth(0)).toContainText('+4')
    await expect(rows.nth(1)).toContainText('Child Node')

    await page.locator('.map-place-card').getByTitle('Choose a reading order').click()
    await page.getByRole('button', { name: 'Top down' }).click()
    await expect(rows.nth(0)).toContainText('Child Node')

    await rows.nth(0).click()
    await expect(page).toHaveURL(/#g\/pr-acme-lib-7\/child$/)
  })

  test('a URL pasted into the search box opens that PR on the map', async ({ page }) => {
    const posted = await serveApi(page)
    await page.goto('/map')
    await page.getByRole('combobox', { name: 'Search graphs' }).fill('https://github.com/acme/lib/pull/7/files')
    await page.getByRole('option', { name: /Open acme\/lib#7/ }).click()

    await expect(page).toHaveURL(/\/map#g\/pr-acme-lib-7$/)
    await expect(page.locator('.map-details-title')).toHaveText('Add the widget (acme/lib#7)')
    await expect(page.locator('.map-blob', { hasText: 'Add the widget' })).toBeVisible()
    expect(posted).toEqual([{ repo: 'acme/lib', number: 7 }])
    // The CLI saved it to its library, so the next load has it again. The browser holds
    // nothing of its own.
    await page.reload()
    await expect(page.locator('.map-details-title')).toHaveText('Add the widget (acme/lib#7)')
    expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([])
  })

  test('the drawer lists your pull requests, and picking one opens it', async ({ page }) => {
    const posted = await serveApi(page)
    await page.goto('/map')
    await page.getByRole('button', { name: 'Open your library' }).click()
    await page.getByRole('button', { name: /Add the widget/ }).click()
    await expect(page).toHaveURL(/\/map#g\/pr-acme-lib-7$/)
    expect(posted).toEqual([{ repo: 'acme/lib', number: 7 }])
  })

  test('without a gh login the drawer says how to get one', async ({ page }) => {
    await serveApi(page, { state: 'logged-out' })
    await page.goto('/map')
    await page.getByRole('button', { name: 'Open your library' }).click()
    await expect(page.locator('.map-menu').getByText('gh auth login')).toBeVisible()
  })

  test('a failure to reach GitHub is not reported as being logged out', async ({ page }) => {
    await serveApi(page, { state: 'failed', error: 'error connecting to api.github.com' })
    await page.goto('/map')
    await page.getByRole('button', { name: 'Open your library' }).click()
    await expect(page.locator('.map-menu').getByText('error connecting to api.github.com')).toBeVisible()
    await expect(page.locator('.map-menu').getByText('gh auth login')).toHaveCount(0)
  })

  test('without the local server a PR URL is just a search', async ({ page }) => {
    await page.goto('/map')
    await page.getByRole('combobox', { name: 'Search graphs' }).fill('acme/lib#7')
    await expect(page.getByRole('option', { name: /Open acme\/lib#7/ })).toHaveCount(0)
  })

  test('the map is the CLI\'s library, ranges from an earlier --open included', async ({ page }) => {
    await serveApi(page)
    await seed(page, 'detangled-earlier', 'Earlier', MINIMAL_YAML)
    await page.goto('/map')
    await expect(page.locator('.map-blob', { hasText: 'Earlier' })).toBeVisible()
    expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([])
  })

  test('a graph can be taken out of the library from the drawer, and put back', async ({ page }) => {
    await serveApi(page)
    await seed(page, 'pr-acme-lib-8', 'Tests in the order (acme/lib#8)', TESTS_YAML)
    await seed(page, 'detangled-earlier', 'Earlier', MINIMAL_YAML.replace('E2E Test Graph', 'Earlier'))
    await page.goto('/map#g/detangled-earlier')
    await expect(page.locator('.map-details-title')).toHaveText('Earlier')
    const menu = page.locator('.map-menu')
    const rows = menu.locator('.map-menu-row')
    await page.getByRole('button', { name: 'Open your library' }).click()
    await expect(rows).toHaveCount(2)

    // The one being read: its column closes and its address goes with it.
    await menu.getByRole('button', { name: 'Remove Earlier from your library' }).click()
    await expect(rows).toHaveCount(1)
    await expect(page.locator('.map-blob')).toHaveCount(1)
    await expect(page).toHaveURL(/\/map$/)
    await expect(page.locator('.map-details-title')).toHaveCount(0)
    expect(libraries.get(page)!.map((g) => g.id)).toEqual(['pr-acme-lib-8'])

    await menu.getByRole('button', { name: 'Undo' }).click()
    await expect(rows).toHaveCount(2)
    expect(libraries.get(page)!.map((g) => g.id)).toEqual(['pr-acme-lib-8', 'detangled-earlier'])
    await menu.getByRole('button', { name: /^Earlier/ }).click()
    await expect(page.locator('.map-details-title')).toHaveText('Earlier')

    // Removed for good: a reload does not have it.
    await page.getByRole('button', { name: 'Open your library' }).click()
    await menu.getByRole('button', { name: 'Remove Earlier from your library' }).click()
    await expect(rows).toHaveCount(1)
    await page.reload()
    await expect(page.locator('.map-blob')).toHaveCount(1)
  })

  test('a removal the server refuses changes nothing, and says so', async ({ page }) => {
    await serveApi(page)
    await seed(page, 'detangled-earlier', 'Earlier', MINIMAL_YAML)
    await page.goto('/map')
    await page.getByRole('button', { name: 'Open your library' }).click()
    await page.route('**/api/local/remove', (r) => r.fulfill({ status: 500, json: { error: 'disk is read-only' } }))
    await page.locator('.map-menu').getByRole('button', { name: 'Remove Earlier from your library' }).click()
    await expect(page.locator('.map-menu-note')).toContainText('could not be removed: disk is read-only')
    await expect(page.locator('.map-menu-row')).toHaveCount(1)
  })

  test('without the local server there is nothing to remove a graph from', async ({ page }) => {
    await page.goto('/map')
    await page.getByRole('button', { name: 'Open your library' }).click()
    await expect(page.locator('.map-menu')).toBeVisible()
    await expect(page.locator('.map-menu-remove')).toHaveCount(0)
  })

  test('an old explorer link lands on the same graph on the map', async ({ page }) => {
    await serveApi(page)
    await seed(page, 'pr-acme-lib-7', 'Add the widget (acme/lib#7)', PR_YAML)
    await page.goto('/map#saved/pr-acme-lib-7')
    await expect(page).toHaveURL(/\/map#g\/pr-acme-lib-7$/)
    await expect(page.locator('.map-details-title')).toHaveText('Add the widget (acme/lib#7)')
  })

})

// A change with a test in it, as the CLI writes one: the order has the test beside the
// code it exercises, and the summary marks its file group as a test file.
const TESTS_YAML = `meta:
  title: "Tests in the order (acme/lib#8)"
  tours:
    - title: "Bottom up"
      nodes: [make, check, use]
  change:
    label: "acme/lib#8"
    base: "1111111aaaaaaa"
    head: "2222222bbbbbbb"
    repo: "acme/lib"
    number: 8
    dependencies: 2
    files:
      - { path: "src/make.ts", status: added, added: 9, removed: 0, decls: 2, role: source, node: src_file }
      - { path: "test/make.test.ts", status: added, added: 5, removed: 0, decls: 1, role: test, node: test_file }
nodes:
  src_file: { title: "src/make.ts", kind: group }
  test_file: { title: "test/make.test.ts", kind: group }
  make: { title: "function make", group: src_file, content: "Makes it." }
  check: { title: "describe(make)", group: test_file, parents: [make], content: "Checks it." }
  use: { title: "function use", group: src_file, parents: [make], content: "Uses it." }
`

test.describe('Pull requests: where the tests go', () => {
  const titles = (page: Page) => page.locator('.map-details-scroll .node-title').allTextContents()

  test('tests are read last until the reader puts them beside their code; a reload starts over', async ({ page }) => {
    await serveApi(page)
    await seed(page, 'pr-acme-lib-8', 'Tests in the order (acme/lib#8)', TESTS_YAML)
    await page.goto('/map#g/pr-acme-lib-8')
    const pill = page.locator('.map-place-card .map-place-tests')
    await expect(pill).toHaveText('Tests last')
    await expect.poll(() => titles(page)).toEqual(['function make', 'function use', 'describe(make)'])

    await pill.click()
    await expect(pill).toHaveText('Tests inline')
    await expect.poll(() => titles(page)).toEqual(['function make', 'describe(make)', 'function use'])

    // Nothing is stored in the browser, so a reload is back to the default.
    await page.reload()
    await expect(page.locator('.map-place-card .map-place-tests')).toHaveText('Tests last')
  })

  // The transport walks the column's order, so it moves the tests with it.
  test('the column and the transport put the tests in the same place', () => {
    const g = parseGraph(TESTS_YAML)
    expect([...testIds(g)]).toEqual(['check'])
    for (const testsLast of [true, false]) {
      expect(tourStops(g, 'custom:0', { testsLast })).toEqual(tourReadingOrder(g, 'custom:0', { testsLast }))
    }
    expect(tourStops(g, 'custom:0', { testsLast: true })).toEqual(['make', 'use', 'check'])
  })

  test('a graph that does not say which nodes are tests offers no choice', async ({ page }) => {
    await serveApi(page)
    await seed(page, 'pr-acme-lib-7', 'Add the widget (acme/lib#7)', PR_YAML)
    await page.goto('/map#g/pr-acme-lib-7')
    await expect(page.locator('.map-place-card .map-place-toolbar')).toBeVisible()
    await expect(page.locator('.map-place-tests')).toHaveCount(0)
  })
})

test.describe('Pull requests: links by name', () => {
  // A doc comment that names a changed function, as the CLI writes it.
  test('a "by name" edge parses with its note', () => {
    const g = parseGraph(`nodes:
  make: { title: "function make", content: x }
  client: { title: "function client", content: x, parents: [{ id: make, rel: [names], note: "in a comment" }] }
`)
    expect(g.nodes.client.parents).toEqual(['make'])
    expect(g.nodes.client.parentRels).toEqual({ make: ['names'] })
    expect(g.nodes.client.parentNotes).toEqual({ make: 'in a comment' })
  })
})

test.describe('Pull requests: the width of the column', () => {
  // A diff line of 80 columns, the limit most code is formatted to, reads whole beside the
  // map on a laptop-sized screen, without a scrollbar.
  test('an 80-column diff line fits without scrolling', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const line = `+${'x'.repeat(80)}`
    const yaml = `meta:
  title: "Wide lines (acme/lib#9)"
nodes:
  wide:
    title: function wide
    content: |
      \`\`\`diff src/wide.ts
      @@ -0,0 +1,1 @@ src/wide.ts
      ${line}
      \`\`\`
`
    await serveApi(page)
    await seed(page, 'pr-acme-lib-9', 'Wide lines (acme/lib#9)', yaml)
    await page.goto('/map#g/pr-acme-lib-9')
    const pre = page.locator('.map-details-scroll pre.code-block--diff')
    await expect(pre).toContainText('x'.repeat(80))
    const { scroll, client } = await pre.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
    expect(scroll).toBeLessThanOrEqual(client)
  })
})
