import { expect, type Page } from '@playwright/test'
import { load as parseYaml } from 'js-yaml'

// Graphs a test has "run detangled on", per page. Every call re-serves the whole list,
// as the CLI does: the app drops any detangled-* graph the server stops listing.
const served = new WeakMap<Page, { id: string; title: string; yaml: string }[]>()

/** Hand a graph to the viewer the way `detangled --open` does — through
 *  /api/local/graphs — and open it on the map. Returns its id. */
export async function createGraph(page: Page, yaml: string): Promise<string> {
  let list = served.get(page)
  if (!list) {
    list = []
    served.set(page, list)
    const graphs = list
    await page.route('**/api/local/graphs', (route) => route.fulfill({ json: { graphs, replace: true } }))
    await page.route('**/api/local/opened', (route) => route.fulfill({ json: {} }))
    // `detangled` writes a token into the page it serves, and the app only asks the API
    // for graphs when there is one. The dev server doesn't, so put one in before the
    // app's module scripts run (they run after the document reaches "interactive").
    await page.addInitScript(() => {
      document.addEventListener('readystatechange', () => {
        if (document.readyState !== 'interactive' || document.querySelector('meta[name="detangled-token"]')) return
        const meta = document.createElement('meta')
        meta.name = 'detangled-token'
        meta.content = 'e2e'
        document.head.append(meta)
      })
    })
  }
  const meta = (parseYaml(yaml) as { meta?: { title?: string } } | null)?.meta
  const id = `detangled-e2e-${list.length + 1}`
  list.push({ id, title: meta?.title ?? id, yaml })
  // A real load, not a hash change: the graph list is fetched once, before first render.
  if (page.url().startsWith('http')) await page.goto('about:blank')
  await page.goto(`/map#g/${id}`)
  // Pointed at a graph, the map opens its reading panel on it.
  await expect(page.locator('.map-details-title')).toHaveText(meta?.title ?? id, { timeout: 10_000 })
  return id
}

/** Minimal valid two-node graph used as a fixture across all tests. */
export const MINIMAL_YAML = `\
meta:
  title: "E2E Test Graph"
  description: "A minimal graph for automated testing"
  start: [root]
nodes:
  root:
    title: Root Node
    short_title: Root
    emoji: "🧪"
    content: |
      This is the root node of a test graph.
    parents: []
  child:
    title: Child Node
    short_title: Child
    emoji: "🔬"
    content: |
      This node depends on root.
    parents: [root]`
