import { test, expect } from './fixtures'
import type { Page } from '@playwright/test'
import { createGraph, MINIMAL_YAML } from './helpers'

// Scrolls the card out of reach so the bar over the column condenses, with a genuine
// scroll event: setting scrollTop to a value it is already at fires none, so this nudges
// off the very bottom when it is already there.
const condenseBar = (page: Page) =>
  page.locator('.map-details-scroll').evaluate((el) => {
    const max = el.scrollHeight - el.clientHeight
    el.scrollTop = el.scrollTop >= max ? Math.max(0, max - 1) : max
  })

// Drags the mobile sheet's own grip by `dy` (negative up), which is how the sheet moves
// between its heights now that there is no seam beside it to drag. Located by class
// rather than by name: it is one control at both heights and its accessible name states
// which step a tap would take, so the name changes as the sheet does.
//
// `hover()` first rather than a fixed sleep: the sheet slides into place over ~250ms, and
// grabbing the grip's coordinates before that settles reads a position it has already
// moved on from.
const pullHandle = async (page: Page, dy: number) => {
  const handle = page.locator('.map-details-handle')
  await handle.hover()
  const box = (await handle.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + dy, { steps: 8 })
  await page.mouse.up()
}

const swipeUpHandle = (page: Page) => pullHandle(page, -92)

test.describe('Map: home screen', () => {
  test('bare /map shows the map with a device graph blob', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Map Test Graph'))
    await page.goto('/map')
    await expect(page.locator('.map-blob', { hasText: 'Map Test Graph' })).toBeVisible()
  })

  // There is no "opening" a graph any more: the map is the reading surface, and a click
  // brings up the graph's card beside it without leaving the map.
  test('clicking a blob opens its card in place, without navigating', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Click Test Graph'))
    await page.goto('/map')
    await page.locator('.map-blob', { hasText: 'Click Test Graph' }).click()
    await expect(page.locator('.map-details-title')).toHaveText('Click Test Graph')
    // Still the map route — but it now carries where the map is pointed, so the place can
    // be reloaded, linked to, and walked back out of with Back.
    await expect(page).toHaveURL(/\/map#g\//)
    await expect(page.locator('.map-canvas')).toBeVisible()

    // The title bar carries no close button: the collapse button beside the search box
    // puts the column away, and picking the blob again brings it back.
    await expect(page.getByLabel('Close details')).toHaveCount(0)
    await page.getByLabel('Collapse the reading panel').click()
    await expect(page.locator('.map-details')).toBeHidden()
    await page.locator('.map-blob', { hasText: 'Click Test Graph' }).click()
    await expect(page.locator('.map-details')).toBeVisible()
  })

  test('search dims non-matching blobs and reports no matches', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Alpha Graph'))
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Beta Graph'))
    await page.goto('/map')
    await zoomOut(page, 4)
    await expect(page.locator('.map-blob')).toHaveCount(2)

    await page.getByLabel('Search graphs').fill('Alpha')
    await expect(page.locator('.map-blob', { hasText: 'Alpha Graph' })).not.toHaveClass(/map-blob--dimmed/)
    await expect(page.locator('.map-blob', { hasText: 'Beta Graph' })).toHaveClass(/map-blob--dimmed/)

    // A dimmed blob is intentionally unclickable — it's out of scope for the search.
    await page.locator('.map-blob', { hasText: 'Beta Graph' }).click({ force: true })
    await expect(page.locator('.map-details')).toHaveCount(0)

    await page.getByLabel('Search graphs').fill('Nothing Matches This')
    await expect(page.getByText(/No graphs match/)).toBeVisible()

    await page.getByLabel('Clear search').click()
    await expect(page.locator('.map-blob--dimmed')).toHaveCount(0)
  })
})

// Search the way a map searches: what drops down is places you could go — the graphs
// themselves and the nodes inside them, each under the graph it lives in — and picking
// one flies there.
test.describe('Map: search finds places, not just graphs', () => {
  const SEARCH_YAML = `meta:
  title: Photosynthesis Basics
nodes:
  light:
    title: Light Reactions
    short_title: Light Reactions
    emoji: "☀️"
    content: The light-dependent stage.
  calvin:
    title: Calvin Cycle
    short_title: Calvin Cycle
    emoji: "🔄"
    parents: [light]
    content: The carbon-fixing stage.
  sugars:
    title: Sugar Output
    short_title: Sugar Output
    emoji: "🍬"
    parents: [calvin]
    content: |
      The end of the chain, and deliberately long: a section can only scroll to the top
      of the column if there is enough text beneath it to scroll under, so the test that
      the panel actually lands on a search result needs something below the result.

      Triose phosphate leaves the cycle and is assembled into glucose, then into sucrose
      for transport and starch for storage. The rest of the fixed carbon is recycled back
      into ribulose bisphosphate so the cycle can run again.

      Every step of that regeneration costs ATP and NADPH, which is why the carbon-fixing
      stage cannot run for long without the light-dependent stage feeding it.

      Storage starch accumulates in the chloroplast through the day and is broken back
      down overnight, which is what keeps respiration supplied when no light is arriving.
`

  test('the list groups graph hits and node hits, and a node hit flies to the node', async ({ page }) => {
    await createGraph(page, SEARCH_YAML)
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Unrelated Graph'))
    await page.goto('/map')
    await zoomOut(page, 4)
    await expect(page.locator('.map-blob')).toHaveCount(2)

    // A query that matches nothing in a title, only a node — the case a title-only
    // search cannot answer at all.
    await page.getByLabel('Search graphs').fill('Calvin')
    const section = page.locator('.map-search-section')
    await expect(section).toHaveCount(1)
    await expect(section.locator('.map-search-section-label')).toHaveText('Photosynthesis Basics')
    await expect(section.locator('.map-search-hit-title')).toHaveText(['Calvin Cycle'])

    // The graph holding the hit stays lit; the one with nothing in it dims.
    await expect(page.locator('.map-blob', { hasText: 'Photosynthesis' })).not.toHaveClass(/map-blob--dimmed/)
    await expect(page.locator('.map-blob', { hasText: 'Unrelated Graph' })).toHaveClass(/map-blob--dimmed/)

    // Picking it opens that node's own section and marks it on the map — the camera had
    // to fly in from an altitude where no node was drawn at all.
    await page.locator('.map-search-hit').first().click()
    await expect(page.locator('.map-details-title')).toHaveText('Photosynthesis Basics')
    await expect(page.locator('.map-details-section--current .node-content')).toBeVisible()
    await expect(page.locator('.map-node--selected')).toHaveCount(1)

    // And the column is actually ON that section, not merely holding it somewhere below
    // the fold: a panel that opens already pointed at a node fills in a frame after it
    // mounts, and a scroll animated across that frame gets cancelled by the layout
    // settling under it.
    const top = await page.locator('.map-details-section--current')
      .evaluate((el) => el.getBoundingClientRect().top)
    expect(top).toBeLessThan(200)
  })

  test('a graph hit is listed under Graphs and frames the whole graph', async ({ page }) => {
    await createGraph(page, SEARCH_YAML)
    await page.goto('/map')

    await page.getByLabel('Search graphs').fill('Photosynth')
    await expect(page.locator('.map-search-section-label').first()).toHaveText('Graphs')
    await page.locator('.map-search-hit').first().click()

    await expect(page.locator('.map-details-title')).toHaveText('Photosynthesis Basics')
    // Framed whole, not zoomed to a node: nothing inside it is picked out.
    await expect(page.locator('.map-node--selected')).toHaveCount(0)
    await expect(page.locator('.map-blob--selected')).toHaveCount(1)
  })

  test('a word that only appears in the prose finds the node, with the sentence it sits in', async ({ page }) => {
    await createGraph(page, SEARCH_YAML)
    await page.goto('/map')

    // "ribulose" is in no title anywhere — only in the body of one node. A title-only
    // index cannot answer this at all.
    await page.getByLabel('Search graphs').fill('ribulose')
    const hit = page.locator('.map-search-hit')
    await expect(hit).toHaveCount(1)
    await expect(hit.locator('.map-search-hit-title')).toHaveText('Sugar Output')
    // The row carries the words it was found in, since its title says nothing about them.
    await expect(hit.locator('.map-search-hit-snippet')).toContainText('ribulose bisphosphate')

    // And it's a place like any other: picking it lands on that node.
    await hit.click()
    await expect(page.locator('.map-details-section--current .node-content')).toContainText('Triose phosphate')
  })

  test('a two-letter query stays on titles, and the third letter opens up the prose', async ({ page }) => {
    await createGraph(page, SEARCH_YAML)
    await page.goto('/map')

    // "st" is in half the prose in the library and in no title here — matching it would
    // hand back the whole graph rather than a result.
    const box = page.getByLabel('Search graphs')
    await box.fill('st')
    await expect(page.locator('.map-search-hit')).toHaveCount(0)

    await box.fill('sta')
    await expect(page.locator('.map-search-hit-snippet').first()).toBeVisible()
  })

  test('hits in the graph being read come first, under a heading that says so', async ({ page }) => {
    // A node whose TITLE matches the query outright, in a graph the reader is not in.
    await createGraph(page, MINIMAL_YAML
      .replace('E2E Test Graph', 'Theatre Notes')
      .replace('title: Child Node', 'title: Stage Directions')
      .replace('short_title: Child', 'short_title: Stage Directions'))
    await createGraph(page, SEARCH_YAML)
    await page.goto('/map')

    // Open the photosynthesis graph — "stage" appears only in its prose, and as a title
    // over in the graph next door.
    await page.getByLabel('Search graphs').fill('Photosynth')
    await page.locator('.map-search-hit').first().click()
    await expect(page.locator('.map-details-title')).toHaveText('Photosynthesis Basics')

    await page.getByLabel('Search graphs').fill('stage')
    const labels = page.locator('.map-search-section-label')
    await expect(labels.first()).toHaveText('In this graph')
    // The stronger title match is still offered — just below the near ones.
    await expect(labels).toContainText(['In this graph', 'Theatre Notes'])
    await expect(page.locator('.map-search-section').first().locator('.map-search-hit-title'))
      .toContainText(['Light Reactions'])
  })

  test('the keyboard drives the list', async ({ page }) => {
    await createGraph(page, SEARCH_YAML)
    await page.goto('/map')

    const box = page.getByLabel('Search graphs')
    await box.fill('Light')
    // The node NAMED for it leads, ahead of the nodes that merely mention it in passing,
    // so Enter on an untouched list lands on the obvious one.
    await expect(page.locator('.map-search-hit-title').first()).toHaveText('Light Reactions')
    await box.press('Enter')
    await expect(page.locator('.map-details-section--current .node-content')).toContainText('light-dependent')

    // Escape with the list closed clears the box, which un-dims the map.
    await box.press('Escape')
    await box.press('Escape')
    await expect(box).toHaveValue('')
  })
})

// The zoom tiers. Wheel events are dispatched on the map's own canvas rather than driven
// through Playwright's mouse, which scrolls the page instead. They're aimed at the blob's
// current centre because the camera zooms toward the cursor — a fixed point would push
// the graph off screen, where the map correctly stops drawing it.
async function zoomAt(page: import('@playwright/test').Page, ticks: number, deltaY: number) {
  const box = await page.locator('.map-blob').first().boundingBox()
  // Clamped into the window: the camera holds the point under the cursor fixed, so an
  // anchor outside the viewport zooms the map away from the screen rather than around
  // what's on it. A blob that is fully visible is unaffected; one that has drifted off
  // an edge (the render pass keeps drawing it for another 200px) would otherwise take
  // the whole map with it.
  const inView = (v: number, hi: number) => Math.max(8, Math.min(hi - 8, v))
  const size = page.viewportSize() ?? { width: 1280, height: 720 }
  const cx = box ? inView(box.x + box.width / 2, size.width) : 400
  const cy = box ? inView(box.y + box.height / 2, size.height) : 300
  await page.evaluate(({ n, dy, x, y }) => {
    const el = document.querySelector('.map-canvas')!
    for (let i = 0; i < n; i++) {
      el.dispatchEvent(new WheelEvent('wheel', {
        deltaY: dy, clientX: x, clientY: y, bubbles: true, cancelable: true,
      }))
    }
  }, { n: ticks, dy: deltaY, x: cx, y: cy })
}

const zoomIn = (page: import('@playwright/test').Page, ticks: number) => zoomAt(page, ticks, -120)
const zoomOut = (page: import('@playwright/test').Page, ticks: number) => zoomAt(page, ticks, 120)

/** Wait for the camera to stop moving.
 *
 *  Selecting anything flies the camera there rather than cutting to it, so a coordinate
 *  read — or a forced click, which skips Playwright's own stability wait — taken straight
 *  after a selection lands somewhere along the flight path instead of at its end. */
async function settle(page: import('@playwright/test').Page) {
  let last: string | null = null
  let stable = 0
  // Three identical reads, not two: a flight that has not started yet looks exactly like
  // one that has finished, and 360ms of stillness is longer than the gap between a click
  // and the first frame of the camera move it triggers.
  await expect.poll(async () => {
    // Both halves of the camera: .map-world carries the pan, .map-terrain the zoom.
    const now = await page.evaluate(() => {
      const world = document.querySelector('.map-world')?.getAttribute('transform') ?? ''
      const terrain = document.querySelector('.map-terrain')?.getAttribute('transform') ?? ''
      return world && terrain ? `${world} ${terrain}` : null
    })
    stable = now !== null && now === last ? stable + 1 : 0
    last = now
    return stable >= 3
  }, { intervals: new Array(50).fill(80), timeout: 10_000 }).toBe(true)
}

const MAP_GROUPED_YAML = `meta:
  title: Zoom Test Graph
nodes:
  intro:
    title: Intro
    content: Start here.
  core:
    title: Core Methods
    kind: group
    parents: [intro]
  alpha:
    title: Alpha
    short_title: Alpha
    group: core
    parents: [intro]
    content: Alpha content.
  beta:
    title: Beta
    short_title: Beta
    group: core
    parents: [alpha]
    content: Beta content.
`

test.describe('Map: zoom reveals groups, then nodes', () => {
  test('a blob opens into group shapes and names, then into nodes', async ({ page }) => {
    await createGraph(page, MAP_GROUPED_YAML)
    await page.goto('/map')
    await expect(page.locator('.map-blob', { hasText: 'Zoom Test Graph' })).toBeVisible()

    // Far out: a blob and its name, nothing from inside it.
    await expect(page.locator('.map-group-blob')).toHaveCount(0)
    await expect(page.locator('.map-node')).toHaveCount(0)
    await expect(page.locator('.map-blob-label')).toHaveText('ZOOM TEST GRAPH')

    // Mid: the group is drawn where its members actually sit, named in plain text outside the blob.
    await zoomIn(page, 8)
    await expect(page.locator('.map-group-blob')).toHaveCount(1)
    await expect(page.locator('.map-group-label')).toHaveText('CORE METHODS')
    await expect(page.locator('.map-node')).toHaveCount(0)

    // Close: the nodes themselves, with their own labels.
    await zoomIn(page, 6)
    await expect(page.locator('.map-node')).toHaveCount(3)
    await expect(page.locator('.map-node-label').filter({ hasText: 'Alpha' })).toBeVisible()

    // Zooming back out puts the graph away again — the tiers are driven by the camera,
    // not latched by having once been revealed.
    await zoomOut(page, 40)
    await expect(page.locator('.map-node')).toHaveCount(0)
    await expect(page.locator('.map-group-blob')).toHaveCount(0)
  })

  // Once a graph's regions show, its name moves out above the blob, over open ground: a
  // click on the name used to fall through to the ground and do nothing. It must open
  // the graph, as a click on the blob does. The name takes no pointer events itself, so
  // this clicks the spot it is drawn at.
  test("clicking a graph's name above its blob opens that graph", async ({ page }) => {
    await createGraph(page, MAP_GROUPED_YAML)
    await page.goto('/map')
    const blob = page.locator('.map-blob', { hasText: 'Zoom Test Graph' })
    await expect(blob).toBeVisible()
    await zoomIn(page, 8)
    await expect(page.locator('.map-group-blob')).toHaveCount(1)

    const label = page.locator('.map-blob-label', { hasText: 'ZOOM TEST GRAPH' })
    const lb = (await label.boundingBox())!
    const bb = (await blob.boundingBox())!
    // The name is above the blob, so this is a click that misses the blob itself.
    expect(lb.y + lb.height).toBeLessThanOrEqual(bb.y + 4)
    await expect(page.locator('.map-details')).toHaveCount(0)
    await page.mouse.click(lb.x + lb.width / 2, lb.y + lb.height / 2)
    await expect(page.locator('.map-details-title')).toHaveText('Zoom Test Graph')
    await expect(page).toHaveURL(/\/map#g\//)
  })

  test('graph and group labels center when contents are hidden and move outside when revealed', async ({ page }) => {
    await createGraph(page, MAP_GROUPED_YAML)
    await page.goto('/map')
    await expect(page.locator('.map-blob', { hasText: 'Zoom Test Graph' })).toBeVisible()

    // Far out: groups and nodes are hidden.
    // The graph label is positioned in the center of the blob.
    const blob = page.locator('.map-blob', { hasText: 'Zoom Test Graph' })
    const graphLabel = page.locator('.map-blob-label', { hasText: 'ZOOM TEST GRAPH' })
    await expect(graphLabel).toBeVisible()
    const blobBoxFar = await blob.boundingBox()
    const graphLabelBoxFar = await graphLabel.boundingBox()
    expect(blobBoxFar).not.toBeNull()
    expect(graphLabelBoxFar).not.toBeNull()
    const blobCenterYFar = blobBoxFar!.y + blobBoxFar!.height / 2
    const labelCenterYFar = graphLabelBoxFar!.y + graphLabelBoxFar!.height / 2
    expect(Math.abs(labelCenterYFar - blobCenterYFar)).toBeLessThan(blobBoxFar!.height * 0.25)

    // Mid zoom: groups are visible, nodes are hidden.
    await zoomIn(page, 8)
    await expect(page.locator('.map-group-blob')).toHaveCount(1)
    await expect(page.locator('.map-node')).toHaveCount(0)

    // The graph label has moved outside (above the blob)
    const graphLabelBoxMid = await graphLabel.boundingBox()
    const blobBoxMid = await blob.boundingBox()
    expect(graphLabelBoxMid!.y + graphLabelBoxMid!.height).toBeLessThanOrEqual(blobBoxMid!.y + 10)

    // The group label is in the center of the group blob
    const groupBlob = page.locator('.map-group-blob')
    const groupLabel = page.locator('.map-group-label', { hasText: 'CORE METHODS' })
    await expect(groupLabel).toBeVisible()
    const groupBlobBoxMid = await groupBlob.boundingBox()
    const groupLabelBoxMid = await groupLabel.boundingBox()
    const groupCenterXMid = groupBlobBoxMid!.x + groupBlobBoxMid!.width / 2
    const groupCenterYMid = groupBlobBoxMid!.y + groupBlobBoxMid!.height / 2
    const groupLabelCenterXMid = groupLabelBoxMid!.x + groupLabelBoxMid!.width / 2
    const groupLabelCenterYMid = groupLabelBoxMid!.y + groupLabelBoxMid!.height / 2
    const distMid = Math.hypot(groupLabelCenterXMid - groupCenterXMid, groupLabelCenterYMid - groupCenterYMid)
    const radiusMid = Math.min(groupBlobBoxMid!.width, groupBlobBoxMid!.height) / 2
    expect(distMid).toBeLessThan(radiusMid * 0.3)

    // Close zoom: nodes are visible
    await zoomIn(page, 6)
    await expect(page.locator('.map-node')).toHaveCount(3)

    // The group label has moved outside the group blob into negative space
    const groupBlobBoxClose = await groupBlob.boundingBox()
    const groupLabelBoxClose = await groupLabel.boundingBox()
    const groupCenterXClose = groupBlobBoxClose!.x + groupBlobBoxClose!.width / 2
    const groupCenterYClose = groupBlobBoxClose!.y + groupBlobBoxClose!.height / 2
    const groupLabelCenterXClose = groupLabelBoxClose!.x + groupLabelBoxClose!.width / 2
    const groupLabelCenterYClose = groupLabelBoxClose!.y + groupLabelBoxClose!.height / 2
    const distClose = Math.hypot(groupLabelCenterXClose - groupCenterXClose, groupLabelCenterYClose - groupCenterYClose)
    const radiusClose = Math.min(groupBlobBoxClose!.width, groupBlobBoxClose!.height) / 2
    expect(distClose).toBeGreaterThan(radiusClose * 0.7)
  })

  // The node tier is keyed on the apparent size of a node's own emoji, not on how much
  // of the screen its graph happens to fill — so a node arrives exactly when the glyph
  // in it becomes legible, and a big graph waits longer for the same legibility rather
  // than showing a mat of unreadable dots at the same footprint a small one is readable
  // at. Crept up one wheel tick at a time so the reading is taken on the very first
  // frame that draws a node.
  test('nodes arrive when their emoji becomes legible', async ({ page }) => {
    await createGraph(page, MAP_EMOJI_YAML)
    await page.goto('/map')
    await expect(page.locator('.map-blob').first()).toBeVisible()

    for (let i = 0; i < 40 && (await page.locator('.map-node').count()) === 0; i++) {
      await zoomIn(page, 1)
    }
    await expect(page.locator('.map-node').first()).toBeVisible()

    // font-size is in the graph's own layout units; the screen CTM is what turns it into
    // pixels. One wheel tick is 1.1x, so the first frame past the threshold lands inside
    // one tick above it.
    const px = await page.locator('.map-node-emoji').first().evaluate((el) => {
      const m = (el as SVGTextElement).getScreenCTM()!
      return +el.getAttribute('font-size')! * Math.hypot(m.a, m.b)
    })
    expect(px).toBeGreaterThan(11.5)
    expect(px).toBeLessThan(13.5)
  })

  // A node is the same size in every graph at a given zoom. It wasn't: a graph's footprint
  // on the map used to come from its node COUNT, so its own layout got squeezed into a
  // box derived from something other than that layout's size, and the layout-units-to-
  // world factor came out different per graph. These two fixtures are the clean case —
  // nine nodes each, so the old rule gave them an identical footprint — but a chain lays
  // out 562 units across and a fan 810, which made the fan's nodes 1.44x smaller than the
  // chain's at the same zoom. Measured on the outline's own screen transform, which is
  // that factor times the shared camera scale: node radius is 20 of these units.
  test('a node is the same size in every graph at the same zoom', async ({ page }) => {
    const chain = ['meta:', '  title: Chain Graph', 'nodes:']
    for (let i = 0; i < 9; i++) {
      chain.push(`  c${i}: { title: Chain ${i}, emoji: "🔗", content: Body ${i}., parents: [${i ? `c${i - 1}` : ''}] }`)
    }
    const fan = ['meta:', '  title: Fan Graph', 'nodes:', '  root: { title: Root, emoji: "🌟", content: Root body. }']
    for (let i = 0; i < 8; i++) {
      fan.push(`  f${i}: { title: Fan ${i}, emoji: "🍃", content: Body ${i}., parents: [root] }`)
    }
    await createGraph(page, chain.join('\n'))
    await createGraph(page, fan.join('\n'))
    await page.goto('/map')

    // Both drawing their own traced outlines, so both transforms carry the real factor
    // rather than the cached silhouette's normalized one.
    await expect(page.locator('.map-blob--detailed')).toHaveCount(2)

    const units = await page.locator('.map-blob-outline').evaluateAll(
      (els) => els.map((el) => {
        const m = (el as SVGPathElement).getScreenCTM()!
        return Math.hypot(m.a, m.b)
      }),
    )
    expect(units).toHaveLength(2)
    expect(Math.max(...units) / Math.min(...units)).toBeLessThan(1.02)
  })

  // The opening view is held back so the map reads as a library rather than opening
  // inside a graph — but "held back" has to mean the graph that dominates the view, not
  // whichever graph is smallest. A two-node graph's blob is barely wider than its own
  // layout, so it reaches legible nodes at a fraction of the footprint a twenty-node one
  // does; holding the whole map until even that one has revealed nothing shrinks a real
  // library to a patch of specks.
  test('one tiny graph does not clamp the whole map', async ({ page }) => {
    const big = ['meta:', '  title: Big Graph', 'nodes:']
    for (let i = 0; i < 20; i++) {
      const parents = i === 0 ? '[]' : `[n${Math.max(0, i - 1 - (i % 3))}]`
      big.push(`  n${i}: { title: Node ${i}, emoji: "🔵", content: Body ${i}., parents: ${parents} }`)
    }
    await createGraph(page, big.join('\n'))
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Tiny Graph'))
    await page.goto('/map')
    await expect(page.locator('.map-blob')).toHaveCount(2)

    const widest = await page.locator('.map-blob').evaluateAll(
      (els) => Math.max(...els.map((e) => e.getBoundingClientRect().width)),
    )
    // Held back by the tiny graph instead, the big one opens at little over half this.
    expect(widest).toBeGreaterThan(90)
  })

  // A graph with no groups has nothing to reveal at the middle tier, so it has to stay a
  // solid blob across that whole band of zoom rather than fading out for a reveal that
  // never arrives. Approached from the inside out: flying in first guarantees the graph's
  // detail is loaded, so the mid-band reading can't be a solid blob merely because
  // nothing had arrived yet.
  test('a group-less graph stays solid through the mid tier', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Flat Graph'))
    await page.goto('/map')
    await expect(page.locator('.map-blob', { hasText: 'Flat Graph' })).toBeVisible()

    // Polled, not read once: fill-opacity is a CSS transition, so a bare read right
    // after a zoom can land mid-animation.
    const blobFill = () =>
      page.locator('.map-blob path').first().evaluate((el) =>
        parseFloat(getComputedStyle(el).fillOpacity),
      )
    const farFill = await blobFill()
    expect(farFill).toBeGreaterThan(0.2)

    await zoomIn(page, 18)
    await expect(page.locator('.map-node')).toHaveCount(2)
    await expect(page.locator('.map-group-blob')).toHaveCount(0)

    // Back out into the band between the group and node thresholds: nothing is drawn
    // inside the blob here, so the blob itself has to carry the whole graph.
    await zoomOut(page, 10)
    await expect(page.locator('.map-node')).toHaveCount(0)
    await expect.poll(blobFill).toBeCloseTo(farFill, 2)
  })
})

test.describe('Map: the details panel is the reading surface', () => {
  // A panel link has to move the camera even when its graph has left the window — that is
  // precisely when the reader can't get there by hand. The render pass culls off-screen
  // graphs, so a focus target resolved from that culled list silently does nothing here.
  test('a panel link moves the map even when the graph has left the window', async ({ page }) => {
    await createGraph(page, MAP_GROUPED_YAML)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    await expect(page.locator('.map-details-scroll .node-link', { hasText: 'Core Methods' })).toBeVisible()

    // Push the graph out of the window by dragging it far off screen, which makes
    // the render pass cull it and stop drawing it.
    await page.evaluate(() => {
      const el = document.querySelector('.map-canvas')!
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: 900, clientY: 400 }))
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: -2500, clientY: -2500 }))
      el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, clientX: -2500, clientY: -2500 }))
    })
    await expect(page.locator('.map-blob')).toHaveCount(0)
    await expect(page.locator('.map-details-scroll .node-link', { hasText: 'Core Methods' })).toBeVisible()

    await page.locator('.map-details-scroll .node-link', { hasText: 'Core Methods' }).click()
    await expect(page.locator('.map-blob')).toHaveCount(1)
    await expect(page.locator('.map-group-blob--selected')).toHaveCount(1)
  })


  test('clicking a node shows its content; panel links move the map', async ({ page }) => {
    await createGraph(page, MAP_GROUPED_YAML)
    await page.goto('/map')
    await expect(page.locator('.map-blob', { hasText: 'Zoom Test Graph' })).toBeVisible()

    // The graph's own card: its region summary, and the way into its groups.
    await page.locator('.map-blob').first().click()
    await expect(page.locator('.map-details-title')).toHaveText('Zoom Test Graph')
    await expect(page.locator('.map-details-scroll .node-link', { hasText: 'Core Methods' })).toBeVisible()
    // The map marks the region whose card is open, at every altitude.
    await expect(page.locator('.map-blob--selected')).toHaveCount(1)

    // The panel holds the whole graph's text, front to back, under the card: one flat
    // list of its nodes, with the group named on each member rather than heading them.
    await expect(page.locator('.map-details-scroll .node-section')).toHaveCount(3)
    await expect(page.locator('.map-details-section', { hasText: 'Alpha content' }).locator('.node-eyebrow')).toContainText('Core Methods')

    // A group link frames that group on the map and lands the column on its first
    // member — without replacing everything else in it.
    await page.locator('.map-details-scroll .node-link', { hasText: 'Core Methods' }).click()
    await expect(page.locator('.map-group-blob--selected')).toHaveCount(1)
    await expect(page.locator('.map-details-section--current')).toHaveCount(1)
    await expect(page.locator('.map-details-section--current')).toContainText('Alpha content')
    await expect(page.locator('.map-details-scroll .node-section')).toHaveCount(3)

    // Fly in and pick a node off the map itself. The group framing is a flight, so let it
    // land first — a wheel tick aimed at a blob that is still moving anchors somewhere
    // other than where it was aimed.
    await settle(page)
    await zoomIn(page, 26)
    await settle(page)
    await expect(page.locator('.map-node')).toHaveCount(3)
    await expect(page.locator('.map-edge').first()).toBeVisible()

    // Whichever node is actually on screen — at node zoom the graph is larger than the
    // window, so `.first()` is often off the edge.
    const onScreen = await page.evaluate(() => {
      const i = [...document.querySelectorAll('.map-node')].findIndex((c) => {
        const b = c.getBoundingClientRect()
        return b.x > 360 && b.right < window.innerWidth && b.y > 60 && b.bottom < window.innerHeight
      })
      return i
    })
    expect(onScreen).toBeGreaterThanOrEqual(0)
    await page.locator('.map-node').nth(onScreen).click({ force: true })
    await expect(page.locator('.map-node--selected')).toHaveCount(1)
    await expect(page.locator('.map-node--selected.elevation-2')).toHaveCount(1)
    await expect(page.locator('.map-node-ring')).toHaveCount(0)
    const selectedStroke = await page.locator('.map-node--selected .map-node-core').evaluate((el) => getComputedStyle(el).stroke)
    expect(selectedStroke).not.toBe('rgb(0, 0, 0)')
    const filter = await page.locator('.map-node--selected .map-node-core').evaluate((el) => getComputedStyle(el).filter)
    expect(filter).toContain('drop-shadow')
    // Marked in the column, with the rest of the graph still around it.
    await expect(page.locator('.map-details-section--current .node-content')).toBeVisible()
    await expect(page.locator('.map-details-scroll .node-section')).toHaveCount(3)
  })

  test('edges are drawn in the same frame as the nodes they join', async ({ page }) => {
    await createGraph(page, MAP_GROUPED_YAML)
    await page.goto('/map')
    await expect(page.locator('.map-blob').first()).toBeVisible()
    await zoomIn(page, 26)
    await expect(page.locator('.map-edge').first()).toBeVisible()

    // The lattice bakes its rotation into node positions but not into edge geometry, so
    // an edge drawn in the wrong frame still renders — it just floats free of the nodes.
    // Every corner of every edge must sit on a node's rim.
    //
    // Measured off the path's own vertices rather than with getPointAtLength. An edge is a
    // filled ribbon now, and its `d` is a CLOSED outline: getPointAtLength(total) walks the
    // closing segment straight back to the start, so sampling the two ends of the path
    // would silently measure the same corner twice and check one end of the edge while
    // claiming to check both. The four corners are two per endpoint, which is stronger.
    const offsets = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll('.map-node-core')] as SVGCircleElement[]
      const pts = nodes.map((c) => new DOMPoint(+c.getAttribute('cx')!, +c.getAttribute('cy')!)
        .matrixTransform(c.getScreenCTM()!))
      const m0 = nodes[0].getScreenCTM()!
      const radius = +nodes[0].getAttribute('r')! * Math.hypot(m0.a, m0.b)
      const nearest = (p: DOMPoint) => Math.min(...pts.map((q) => Math.hypot(p.x - q.x, p.y - q.y)))
      return [...document.querySelectorAll('.map-edge')].flatMap((e) => {
        const path = e as SVGPathElement
        const m = path.getScreenCTM()!
        const nums = (path.getAttribute('d') ?? '').match(/-?\d+(\.\d+)?/g)?.map(Number) ?? []
        const corners: number[] = []
        for (let i = 0; i + 1 < nums.length; i += 2) {
          corners.push(nearest(new DOMPoint(nums[i], nums[i + 1]).matrixTransform(m)) / radius)
        }
        return corners
      })
    })
    // Four corners on every edge of the sample, not a handful from one of them.
    expect(offsets.length).toBeGreaterThanOrEqual(8)
    for (const off of offsets) expect(off).toBeCloseTo(1, 1)
  })

  test('details panel loads from the bottom in mobile mode like Google Maps', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Mobile Sheet Graph'))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/map')

    // Click blob to open details panel
    await page.locator('.map-blob').click()
    await expect(page.locator('.map-details')).toBeVisible()
    await expect(page.locator('.map-details-title')).toHaveText('Mobile Sheet Graph')

    // Verify it docks at the bottom as a bottom sheet (wait for slide-up animation)
    await expect.poll(async () => {
      const box = await page.locator('.map-details').boundingBox()
      return box ? Math.round(box.y + box.height) : 0
    }).toBe(844)

    const panelBox = await page.locator('.map-details').boundingBox()
    expect(panelBox).not.toBeNull()
    if (panelBox) {
      expect(panelBox.x).toBe(0)
      expect(panelBox.width).toBe(390)
      // Panel top is in the lower half of the screen
      expect(panelBox.y).toBeGreaterThan(200)
    }

    // No seam beside a phone's bottom sheet any more — just its own pull handle, up top.
    await expect(page.getByLabel('Expand to read')).toBeVisible()
    await expect(page.locator('.map-divider')).toHaveCount(0)

    // Dismiss: the map is still reachable at the peek height, so tapping it — same as
    // everywhere else on the map route — is how the graph closes, not a button in the
    // dropdown (which drops "Close this graph" for exactly this reason at this height).
    await page.locator('.map-canvas').evaluate((el) => {
      const o = { bubbles: true, pointerId: 1, clientX: 350, clientY: 60 }
      el.dispatchEvent(new PointerEvent('pointerdown', o))
      el.dispatchEvent(new PointerEvent('pointerup', o))
    })
    await expect(page.locator('.map-details')).toHaveCount(0)
  })
})

// The transport dock only comes up over a region long enough to be worth stepping by
// hand (see MapDetails' `hasLongScroll`) — padded with filler so the column actually has
// that much to scroll through, the same way the "Tall Graph" fixture above does.
const TOUR_FILLER = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(40)
const MAP_TOUR_YAML = `meta:
  title: Tour Test Graph
  tours:
    - title: "The short way"
      nodes: [intro, alpha, beta]
nodes:
  intro:
    title: Intro
    short_title: Intro
    content: "Start here. ${TOUR_FILLER}"
  alpha:
    title: Alpha
    short_title: Alpha
    parents: [intro]
    content: "Alpha content. ${TOUR_FILLER}"
  beta:
    title: Beta
    short_title: Beta
    parents: [alpha]
    content: "Beta content. ${TOUR_FILLER}"
`

test.describe('Map: tours walk the terrain', () => {
  test('the card lists the graph\'s own tours and nothing else', async ({ page }) => {
    await createGraph(page, MAP_TOUR_YAML)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    await page.locator('.header-tour-selector-btn').click()
    const items = page.locator('.header-menu--selector .header-menu-item')
    await expect(items).toHaveText([
      'The short way',
    ])
  })

  test('a tour moves the camera and the column together; the bar counts where the reader is', async ({ page }) => {
    await createGraph(page, MAP_TOUR_YAML)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    await page.locator('.header-tour-selector-btn').click()
    await page.locator('.header-menu--selector .header-menu-item', { hasText: 'The short way' }).click()

    // Stop one: the map picks the node out, the column marks it, the bar counts it.
    await expect(page.locator('.map-node--selected')).toHaveCount(1)
    await expect(page.locator('.map-details-section--current')).toContainText('Intro')
    await expect(page.locator('.map-details-bar-position')).toHaveText(' · 1 of 3')

    // Any other way of moving keeps the count: a node picked on the map. Framed whole
    // first, since closing in on one node can leave another under the zoom buttons.
    await page.getByRole('button', { name: 'Fit to screen' }).click()
    await settle(page)
    await page.locator('.map-svg .map-node[data-node-id="beta"]').click()
    await expect(page.locator('.map-details-section--current')).toContainText('Beta')
    await expect(page.locator('.map-details-bar-position')).toHaveText(' · 3 of 3')

    // The tour's step buttons are gone: scrolling, with the map tethered, steps it.
    await expect(page.getByLabel('Next stop')).toHaveCount(0)
  })
})

const MAP_EMOJI_YAML = `meta:
  title: Emoji Map Graph
nodes:
  first:
    title: First Group
    kind: group
  second:
    title: Second Group
    kind: group
  alpha:
    title: Alpha
    short_title: Alpha
    emoji: "🌱"
    group: first
    content: Alpha content.
  beta:
    title: Beta
    short_title: Beta
    emoji: "🌿"
    group: first
    parents: [alpha]
    content: Beta content.
  gamma:
    title: Gamma
    short_title: Gamma
    emoji: "🍂"
    group: second
    parents: [beta]
    content: Gamma content.
`

test.describe('Map: nodes and regions look like the graph they come from', () => {
  test('a node is a white disc with a dark rim and its own emoji', async ({ page }) => {
    await createGraph(page, MAP_EMOJI_YAML)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    await zoomIn(page, 26)
    await expect(page.locator('.map-node-core').first()).toBeVisible()

    // Same treatment as the graph view: white fill, dark rim — not a tinted dot.
    const core = await page.locator('.map-node-core').first().evaluate((el) => {
      const s = getComputedStyle(el)
      return { fill: s.fill, stroke: s.stroke }
    })
    expect(core.fill).toBe('rgb(255, 255, 255)')
    expect(core.stroke).not.toBe(core.fill)

    await expect(page.locator('.map-node-emoji')).toHaveText(['🌱', '🌿', '🍂'])

    // Resting nodes have elevation-0 (no elevation). The details panel is docked to
    // the LEFT edge (see MapDetails.css), so the top-right corner is the one point
    // guaranteed to be neither under it nor wherever zooming-in landed the cursor —
    // that node is hovered (elevation-1), not resting, and the point here is the
    // other two.
    const { width } = page.viewportSize() ?? { width: 1280, height: 720 }
    await page.mouse.move(width - 10, 10)
    await expect(page.locator('.map-node.elevation-0')).toHaveCount(3)
  })

  test('each group carries its own colour, as it does in the graph view', async ({ page }) => {
    await createGraph(page, MAP_EMOJI_YAML)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    await zoomIn(page, 14)
    await expect(page.locator('.map-group-blob')).toHaveCount(2)

    const fills = await page.locator('.map-group-blob').evaluateAll(
      (els) => els.map((e) => (e as SVGPathElement).style.fill),
    )
    expect(new Set(fills).size).toBe(fills.length)
  })

  // Regions are carved out of one landmass now, so neighbours meet along a shared border
  // with nothing between them: the only thing saying where one ends and the next begins is
  // that they are different colours. Which makes this the assertion that matters, and it
  // has to be made against the DRAWN paths — two regions can be unrelated in the graph and
  // still end up side by side once the layout has folded them together.
  test('no two regions that meet on the map are the same colour', async ({ page }) => {
    await createGraph(page, MAP_TINT_YAML)
    await page.goto('/map')
    await expect(page.locator('.map-blob').first()).toBeVisible()
    await zoomIn(page, 11)
    await expect.poll(async () => page.locator('.map-group-blob').count()).toBeGreaterThan(4)
    await settle(page)

    const report = await page.evaluate(() => {
      const blobs = Array.from(document.querySelectorAll('.map-group-blob')) as unknown as SVGGeometryElement[]
      const svg = blobs[0].ownerSVGElement as SVGSVGElement
      const sp = svg.createSVGPoint()
      const holder = (x: number, y: number) => {
        sp.x = x
        sp.y = y
        for (const b of blobs) if (b.isPointInFill(sp as unknown as DOMPoint)) return b
        return null
      }
      // One box round the lot, walked on a grid fine enough that no two regions can meet
      // without a pair of samples landing either side of where they do.
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
      for (const b of blobs) {
        const bb = b.getBBox()
        x0 = Math.min(x0, bb.x); y0 = Math.min(y0, bb.y)
        x1 = Math.max(x1, bb.x + bb.width); y1 = Math.max(y1, bb.y + bb.height)
      }
      const step = Math.max(2, Math.min(x1 - x0, y1 - y0) / 90)
      const at: (SVGGeometryElement | null)[][] = []
      for (let i = 0; x0 + i * step <= x1; i++) {
        const col: (SVGGeometryElement | null)[] = []
        for (let j = 0; y0 + j * step <= y1; j++) col.push(holder(x0 + i * step, y0 + j * step))
        at.push(col)
      }
      const meetings = new Set<string>()
      const clashes: string[] = []
      const idOf = (b: SVGGeometryElement) => b.getAttribute('data-group-id') ?? ''
      const check = (a: SVGGeometryElement | null, b: SVGGeometryElement | null) => {
        if (!a || !b || a === b) return
        const key = [idOf(a), idOf(b)].sort().join('|')
        if (meetings.has(key)) return
        meetings.add(key)
        if (a.style.fill === b.style.fill) clashes.push(`${key} both ${a.style.fill}`)
      }
      for (let i = 0; i < at.length; i++) {
        for (let j = 0; j < at[i].length; j++) {
          if (i + 1 < at.length) check(at[i][j], at[i + 1][j])
          if (j + 1 < at[i].length) check(at[i][j], at[i][j + 1])
        }
      }
      return { regions: blobs.length, meetings: meetings.size, clashes }
    })

    // The fixture is a chain with branches, so several pairs really do meet.
    expect(report.meetings).toBeGreaterThan(3)
    expect(report.clashes).toEqual([])
  })
})

// The reading panel on desktop. There is no seam beside it any more — neither pane is
// resizable on either platform — so the panel is a plain function of the viewport, and
// the only control left is the collapse button beside the search box.
test.describe('Map: the reading panel on desktop', () => {
  test('opens at 60% of the screen, with the search box and its collapse button matching its width exactly', async ({ page }) => {
    await createGraph(page, MAP_TOUR_YAML)
    await page.setViewportSize({ width: 1200, height: 800 })
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    await expect(page.locator('.map-divider')).toHaveCount(0)

    const panel = (await page.locator('.map-details').boundingBox())!
    expect(panel.width).toBeGreaterThan(710)
    expect(panel.width).toBeLessThan(730)

    const search = (await page.locator('.map-search-container').boundingBox())!
    expect(Math.abs(search.width - panel.width)).toBeLessThan(2)
    await expect(page.getByLabel('Collapse the reading panel')).toBeVisible()
  })

  test('a very wide window still caps the panel at the width 80 columns of code need', async ({ page }) => {
    await createGraph(page, MAP_TOUR_YAML)
    await page.setViewportSize({ width: 2000, height: 1000 })
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    const panel = (await page.locator('.map-details').boundingBox())!
    expect(panel.width).toBeLessThanOrEqual(802)
  })

  test('a narrow desktop window still keeps the panel at a readable floor', async ({ page }) => {
    await createGraph(page, MAP_TOUR_YAML)
    await page.setViewportSize({ width: 800, height: 700 })
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    const panel = (await page.locator('.map-details').boundingBox())!
    expect(panel.width).toBeGreaterThanOrEqual(338)
  })

  test('the collapse button puts the panel away, and picking the graph again brings it back the same width', async ({ page }) => {
    await createGraph(page, MAP_TOUR_YAML)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    const open = (await page.locator('.map-details').boundingBox())!

    // One control, and it only ever answers one question: is the reading panel here.
    // There is no "hide the map" any more — the terrain is what everything else is laid
    // over, and offering to put it away was offering a state a map should not have.
    await page.getByLabel('Collapse the reading panel').click()
    await expect(page.locator('.map-details')).toBeHidden()
    await expect(page.getByLabel('Collapse the reading panel')).toHaveCount(0)

    // The graph it was showing is not lost on the way out and back.
    await page.locator('.map-blob').first().click()
    await expect(page.locator('.map-details')).toBeVisible()
    await expect(page.locator('.map-details-title')).toHaveText('Tour Test Graph')
    const back = (await page.locator('.map-details').boundingBox())!
    expect(Math.abs(back.width - open.width)).toBeLessThan(2)
  })

  test('following a link in the column centres the node in the map beside it', async ({ page }) => {
    await createGraph(page, MAP_TOUR_YAML)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    // Let the panel's own slide-in settle before reading its position: mid-animation its
    // x is still transitioning toward 0, and a boundingBox read during that would derive
    // the wrong inset from it.
    await expect.poll(async () => (await page.locator('.map-details').boundingBox())?.x).toBe(0)

    const panel = (await page.locator('.map-details').boundingBox())!
    await page.locator('.map-details-scroll .node-link', { hasText: 'Alpha' }).first().click()
    const disc = page.locator('.map-node--selected .map-node-core')
    await expect(disc).toHaveCount(1)
    const inset = panel.x + panel.width
    const expected = inset + (page.viewportSize()!.width - inset) / 2
    // Polled, not sampled: the camera flies to a selection rather than cutting to it, so
    // a single read lands somewhere along the way.
    await expect.poll(async () => {
      const box = await disc.boundingBox()
      return box ? Math.abs(box.x + box.width / 2 - expected) < 3 : false
    }).toBe(true)
  })

  // Tether turns the column's own scroll into the SELECTION, not merely a camera move:
  // the section the reader arrives at lights up on the terrain and is marked in the
  // column, exactly as tapping that node on the map would. What it must not do is scroll
  // the column — the reader's own scroll is what got it there, and scrolling to the
  // selection (which every other path does) would fight the finger that caused it.
  test('tethering selects the section scrolled to, without scrolling the column back', async ({ page }) => {
    // Its own fixture, deliberately wordy: tethering is a fact about where a scroll has
    // got to, and the three-line MAP_TOUR_YAML column has no scroll range to get anywhere
    // in — every section is on screen at once, so the answer is "the first one" whatever
    // the reader does.
    const filler = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(40)
    await createGraph(page, `meta:
  title: Tall Graph
nodes:
  intro:
    title: Intro
    content: ${filler}
  alpha:
    title: Alpha
    parents: [intro]
    content: ${filler}
  beta:
    title: Beta
    parents: [alpha]
    content: ${filler}
`)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    await expect.poll(async () => (await page.locator('.map-details').boundingBox())?.x).toBe(0)

    // On from the start, and shown as on by the CARD, with nothing scrolled yet. The bar's
    // own pill only appears once the card is out of reach, so if the card carried no
    // Tether the only way to reach the toggle would be to scroll past everything it
    // applies to.
    await expect(page.getByLabel('Untether the map from the text')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Tethered', exact: true })).toHaveAttribute('aria-pressed', 'true')

    // Scrolled the way a reader scrolls: the tether follows the reader's own scrolling, and
    // not the scrolls the app makes for a selection.
    const scroller = page.locator('.map-details-scroll')
    const max = await scroller.evaluate((el) => el.scrollHeight - el.clientHeight)
    await scroller.hover()
    await page.mouse.wheel(0, max + 2000)
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(max)

    // The terrain and the column agree on where the reader now is.
    await expect(page.locator('.map-svg .map-node--selected')).toHaveAttribute('data-node-id', 'beta')
    await expect(page.locator('.map-details-scroll .map-details-section--current')).toHaveAttribute('data-node-id', 'beta')

    // The bar's count is a statement about where the reader is, so it moves with them.
    await expect(page.locator('.map-details-bar-position')).toHaveText(' · 3 of 3')

    // And the selection travelling back never moved the column off where it was left.
    await page.waitForTimeout(400)
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(max)

    // The tether suppresses exactly one scroll — the echo of its own emission — and not a
    // scroll the reader afterwards asks for by hand. Picking the node the column is
    // already parked on is the case that catches a suppression left standing: it changes
    // no state, so nothing consumes it on its own.
    // And once the card has gone, the bar carries the same toggle.
    await expect(page.getByLabel('Untether the map from the text')).toBeVisible()

    await page.locator('.map-svg .map-node[data-node-id="beta"]').click()
    await page.locator('.map-details-scroll .node-link').first().click()
    await expect.poll(async () => scroller.evaluate((el) => el.scrollTop)).not.toBe(max)
  })
})

test.describe('Map: mobile gestures', () => {
  test('pinch-to-zoom gesture zooms the canvas', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Gesture Test Graph'))
    await page.goto('/map')
    await expect(page.locator('.map-blob')).toBeVisible()

    const initialWidth = await page.locator('.map-blob').boundingBox().then((b) => b!.width)

    // Simulate two-finger pinch-out (spread) to zoom in
    await page.evaluate(() => {
      const el = document.querySelector('.map-canvas')!
      el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 200, clientY: 300, bubbles: true }))
      el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, clientX: 260, clientY: 300, bubbles: true }))
      // Spread fingers from 60px distance to 180px distance
      el.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 140, clientY: 300, bubbles: true }))
      el.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientX: 320, clientY: 300, bubbles: true }))
      el.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 140, clientY: 300, bubbles: true }))
      el.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientX: 320, clientY: 300, bubbles: true }))
    })

    await expect.poll(async () => {
      const b = await page.locator('.map-blob').boundingBox()
      return b ? b.width : 0
    }).toBeGreaterThan(initialWidth * 1.5)
  })

  test('double-tap zooms in toward the tapped location', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Double Tap Graph'))
    await page.goto('/map')
    await expect(page.locator('.map-blob')).toBeVisible()

    const initialWidth = await page.locator('.map-blob').boundingBox().then((b) => b!.width)

    // Quick double-tap at (250, 300)
    await page.evaluate(() => {
      const el = document.querySelector('.map-canvas')!
      // Tap 1
      el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 250, clientY: 300, bubbles: true }))
      el.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 250, clientY: 300, bubbles: true }))
      // Tap 2 within 100ms
      setTimeout(() => {
        el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 250, clientY: 300, bubbles: true }))
        el.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 250, clientY: 300, bubbles: true }))
      }, 50)
    })

    await expect.poll(async () => {
      const b = await page.locator('.map-blob').boundingBox()
      return b ? b.width : 0
    }, { timeout: 4000 }).toBeGreaterThan(initialWidth * 1.3)
  })

  test('two-finger tap zooms out', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Two Finger Tap Graph'))
    await page.goto('/map')
    await expect(page.locator('.map-blob')).toBeVisible()

    // First zoom in so we have room to zoom out
    await zoomIn(page, 4)
    const initialWidth = await page.locator('.map-blob').boundingBox().then((b) => b!.width)

    // Quick two-finger tap without moving
    await page.evaluate(() => {
      const el = document.querySelector('.map-canvas')!
      el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 200, clientY: 300, bubbles: true }))
      el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, clientX: 260, clientY: 300, bubbles: true }))
      el.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 200, clientY: 300, bubbles: true }))
      el.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientX: 260, clientY: 300, bubbles: true }))
    })

    await expect.poll(async () => {
      const b = await page.locator('.map-blob').boundingBox()
      return b ? b.width : 0
    }).toBeLessThan(initialWidth * 0.8)
  })
})

test.describe('Map: fit to screen control', () => {
  // The camera reads as two attributes now — the pan on .map-world, the zoom on
  // .map-terrain — so "where is the camera" means both of them together.
  const camera = (page: import('@playwright/test').Page) => page.evaluate(() => {
    const world = document.querySelector('.map-world')?.getAttribute('transform') ?? ''
    const terrain = document.querySelector('.map-terrain')?.getAttribute('transform') ?? ''
    return `${world} ${terrain}`
  })

  test('fit to screen button frames the current or most recent graph', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Center Recent Graph'))
    await page.goto('/map')

    const fitBtn = page.getByRole('button', { name: 'Fit to screen' })
    await expect(fitBtn).toBeVisible()

    // Pan away and zoom out
    await zoomOut(page, 4)
    const initialTransform = await camera(page)

    // Click fit to screen with no graph selected: frames recent graph
    await fitBtn.click()

    // Transform should have updated
    await expect.poll(async () => {
      const t = await camera(page)
      return t !== initialTransform
    }).toBe(true)

    // Select the blob and verify clicking fit to screen frames the selected graph taking panel into account
    await page.locator('.map-blob', { hasText: 'Center Recent Graph' }).click()
    await expect(page.locator('.map-details')).toBeVisible()

    // Click fit to screen while graph is selected. Read once the flight has landed — the
    // camera travels to a framing rather than cutting to it.
    await fitBtn.click()
    await settle(page)
    const framedWithPanelTransform = await camera(page)

    // Pan or zoom away
    await page.locator('.map-control-btn[aria-label="Zoom in"]').click()
    await settle(page)
    const zoomedTransform = await camera(page)
    expect(zoomedTransform).not.toBe(framedWithPanelTransform)

    // Click fit to screen again to return to framed view
    await fitBtn.click()

    await expect.poll(async () => {
      const t = await camera(page)
      return t === framedWithPanelTransform
    }).toBe(true)

    // With a node selected it still shows the whole graph, not the node, and leaves the
    // node selected: only the camera moves.
    const node = page.locator('.map-svg .map-node').first()
    const nodeId = await node.getAttribute('data-node-id')
    await node.click()
    await settle(page)
    expect(await camera(page)).not.toBe(framedWithPanelTransform)
    await fitBtn.click()
    await expect.poll(async () => (await camera(page)) === framedWithPanelTransform).toBe(true)
    await expect(page.locator('.map-svg .map-node--selected')).toHaveAttribute('data-node-id', nodeId!)
  })
})

test.describe('Map: graph spacing', () => {
  test('graphs are placed with sufficient spacing and do not overlap', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Graph Alpha'))
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Graph Beta'))
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Graph Gamma'))
    await page.goto('/map')

    // Zoom out to reveal all graphs
    await zoomOut(page, 5)
    await expect(page.locator('.map-blob')).toHaveCount(3)

    // Evaluate on-screen bounding boxes of all blobs
    const blobs = page.locator('.map-blob')
    const count = await blobs.count()
    const boxes: { x: number; y: number; width: number; height: number; cx: number; cy: number }[] = []

    for (let i = 0; i < count; i++) {
      const box = await blobs.nth(i).boundingBox()
      expect(box).not.toBeNull()
      boxes.push({
        ...box!,
        cx: box!.x + box!.width / 2,
        cy: box!.y + box!.height / 2,
      })
    }

    // Verify each pair has clear space between them and never overlaps
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]
        const b = boxes[j]
        const centerDist = Math.hypot(a.cx - b.cx, a.cy - b.cy)
        const radiusA = Math.max(a.width, a.height) / 2
        const radiusB = Math.max(b.width, b.height) / 2
        const edgeGap = centerDist - radiusA - radiusB

        // Must not overlap and must have breathing room — measured against the graphs
        // themselves rather than in fixed pixels, since the map packs graphs close (see
        // packEntries) and how many pixels that gap spans depends on the zoom
        expect(edgeGap).toBeGreaterThan(Math.min(radiusA, radiusB) * 0.5)
      }
    }
  })
})

test.describe('Map: entity selection, framing, fading, and container hierarchy navigation', () => {
  test('clicking graph, group, node frames and fades appropriately, and clicking outside ascends hierarchy', async ({ page }) => {
    // Six framings, each of them a camera flight that has to land before the next click
    // can be aimed. Worth more than the default budget.
    test.setTimeout(90_000)
    await createGraph(page, MAP_GROUPED_YAML)
    await page.goto('/map')

    // 1. Click graph blob
    const blob = page.locator('.map-blob').first()
    await expect(blob).toBeVisible()
    await blob.click()

    // Opens in text pane and frames graph
    await expect(page.locator('.map-details')).toBeVisible()
    await expect(page.locator('.map-details-bar-title')).toHaveText('Zoom Test Graph')
    // The graph is what the panel is showing. Nothing is ringed to say so — the map marks
    // a selection by standing everything else down around it — so the class is the mark.
    await expect(page.locator('.map-blob--selected')).toHaveCount(1)

    // 2. Click group 'Core Methods'
    await expect(page.locator('.map-group-blob')).toBeVisible()
    await settle(page)
    const groupBlob = page.locator('.map-group-blob').first()
    await groupBlob.click({ force: true })

    // Group is selected: opened in text pane, framed
    await expect(page.locator('.map-group-blob--selected')).toHaveCount(1)
    await expect(page.locator('.map-details-section--current')).toContainText('Core Methods')

    // Intra-graph fading for group selection: member nodes opacity 1, non-member opacity 0.2
    const opacitiesGroupSel = await page.evaluate(() => {
      const getOpacity = (id: string) => {
        const el = document.querySelector(`.map-node[data-node-id="${id}"]`) as HTMLElement | null
        return el ? (el.style.opacity || getComputedStyle(el).opacity) : null
      }
      return {
        alpha: getOpacity('alpha'),
        beta: getOpacity('beta'),
        intro: getOpacity('intro'),
      }
    })
    expect(opacitiesGroupSel.alpha).toBe('1')
    expect(opacitiesGroupSel.beta).toBe('1')
    expect(opacitiesGroupSel.intro).toBe('0.2')

    // 3. Click node 'Alpha'
    await settle(page)
    const alphaNode = page.locator('.map-node[data-node-id="alpha"]')
    await alphaNode.click({ force: true })

    // Node is selected: opened in text pane, framed without fitting edges
    await expect(page.locator('.map-node--selected')).toHaveCount(1)
    await expect(page.locator('.map-details-section--current')).toContainText('Alpha')

    // Intra-graph fading for node selection: selected node opacity 1, other nodes opacity 0.2
    const opacitiesNodeSel = await page.evaluate(() => {
      const getOpacity = (id: string) => {
        const el = document.querySelector(`.map-node[data-node-id="${id}"]`) as HTMLElement | null
        return el ? (el.style.opacity || getComputedStyle(el).opacity) : null
      }
      return {
        alpha: getOpacity('alpha'),
        beta: getOpacity('beta'),
        intro: getOpacity('intro'),
      }
    })
    expect(opacitiesNodeSel.alpha).toBe('1')
    expect(opacitiesNodeSel.beta).toBe('0.2')
    expect(opacitiesNodeSel.intro).toBe('0.2')

    // 4. Click outside the node -> ascends to container group 'Core Methods'
    await settle(page)
    await page.evaluate(() => {
      const canvas = document.querySelector('.map-canvas')!
      const rect = canvas.getBoundingClientRect()
      // Click at an empty position outside the selected node
      const evt = { bubbles: true, clientX: rect.right - 30, clientY: rect.bottom - 30 }
      canvas.dispatchEvent(new PointerEvent('pointerdown', evt))
      canvas.dispatchEvent(new PointerEvent('pointerup', evt))
    })

    // Container (group 'Core Methods') is now selected
    await expect(page.locator('.map-group-blob--selected')).toHaveCount(1)
    await expect(page.locator('.map-details-section--current')).toContainText('Core Methods')

    // 5. Click outside group -> ascends to container graph
    await settle(page)
    await page.evaluate(() => {
      const canvas = document.querySelector('.map-canvas')!
      const rect = canvas.getBoundingClientRect()
      const evt = { bubbles: true, clientX: rect.right - 30, clientY: rect.bottom - 30 }
      canvas.dispatchEvent(new PointerEvent('pointerdown', evt))
      canvas.dispatchEvent(new PointerEvent('pointerup', evt))
    })

    // Container (graph) is now selected
    await expect(page.locator('.map-blob--selected')).toHaveCount(1)
    await expect(page.locator('.map-group-blob--selected')).toHaveCount(0)

    // 6. Click outside graph on canvas -> deselects and zooms out a little
    await settle(page)
    const scaleBefore = await page.evaluate(() => {
      const g = document.querySelector('.map-terrain') as SVGGElement
      const transform = g.getAttribute('transform') || ''
      const match = /scale\(([^)]+)\)/.exec(transform)
      return match ? parseFloat(match[1]) : 1
    })

    await page.evaluate(() => {
      const canvas = document.querySelector('.map-canvas')!
      const rect = canvas.getBoundingClientRect()
      const evt = { bubbles: true, clientX: rect.right - 30, clientY: rect.bottom - 30 }
      canvas.dispatchEvent(new PointerEvent('pointerdown', evt))
      canvas.dispatchEvent(new PointerEvent('pointerup', evt))
    })

    // Selection cleared and zoomed out a little — polled, because the step is flown
    // rather than cut to, so an immediate read catches it partway.
    await expect(page.locator('.map-details')).toBeHidden()
    const readScale = () => page.evaluate(() => {
      const g = document.querySelector('.map-terrain') as SVGGElement
      const transform = g.getAttribute('transform') || ''
      const match = /scale\(([^)]+)\)/.exec(transform)
      return match ? parseFloat(match[1]) : 1
    })
    await expect.poll(async () => (await readScale()) / scaleBefore).toBeCloseTo(0.7, 1)
    expect(await readScale()).toBeLessThan(scaleBefore)
  })
})


test.describe('Map: the place is in the URL', () => {
  test('a selection is addressable, reloads into itself, and Back walks out of it', async ({ page }) => {
    test.setTimeout(90_000)
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Linkable Graph'))
    await page.goto('/map')
    await page.locator('.map-blob', { hasText: 'Linkable Graph' }).click()
    await expect(page.locator('.map-details-title')).toHaveText('Linkable Graph')
    await expect(page).toHaveURL(/#g\//)

    const graphUrl = page.url()
    await page.locator('.map-details-scroll .node-link', { hasText: 'Child' }).first().click()
    await expect(page).toHaveURL(/#g\/[^/]+\/child$/)

    // Reloading that URL opens the same card on the same node.
    await page.reload()
    await expect(page.locator('.map-details-title')).toHaveText('Linkable Graph')
    await expect(page.locator('.map-details-section--current')).toContainText('Child')

    // Back returns to the section the link was in, then to the map itself, which follows.
    await page.goBack()
    await expect(page).toHaveURL(`${graphUrl}/root`)
    await expect(page.locator('.map-details-section--current')).toContainText('Root Node')
    await page.goBack()
    await expect(page).toHaveURL(/\/map$/)
    await expect(page.locator('.map-details')).toHaveCount(0)
    await page.goForward()
    await page.goForward()
    await expect(page).toHaveURL(`${graphUrl}/child`)
    await expect(page.locator('.map-details-title')).toHaveText('Linkable Graph')
    await expect(page.locator('.map-details-section--current')).toContainText('Child')
  })

  test('Back and Forward walk the graphs read, one already linked to included', async ({ page }) => {
    const first = await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'First Read'))
    const second = await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Second Read'))
    const title = page.locator('.map-details-title')
    await page.getByRole('button', { name: 'Open your library' }).click()
    await page.locator('.map-menu-item', { hasText: 'First Read' }).click()
    await expect(page).toHaveURL(new RegExp(`#g/${first}$`))
    for (let i = 0; i < 2; i++) {
      await page.goBack()
      await expect(page).toHaveURL(new RegExp(`#g/${second}$`))
      await expect(title).toHaveText('Second Read')
      await page.goForward()
      await expect(page).toHaveURL(new RegExp(`#g/${first}$`))
      await expect(title).toHaveText('First Read')
    }
  })

  test('jumping to a change is a step Back can undo, and scrolling to one is not', async ({ page }) => {
    const filler = Array.from({ length: 60 }, (_, i) => `      Line ${i}.\n\n`).join('')
    const id = await createGraph(page, `\
meta:
  title: "Long Read"
  start: [a]
nodes:
${['a', 'b', 'c', 'd'].map((n, i) => `  ${n}:
    title: Change ${n}
    content: |
${filler}
    parents: [${i ? 'abcd'[i - 1] : ''}]
`).join('')}`)
    const length = () => page.evaluate(() => window.history.length)
    const at = (n: string) => new RegExp(`#g/${id}/${n}$`)
    const section = (n: string) => page.locator(`.map-details-section[data-node-id="${n}"]`)
    const before = await length()

    // Scrolling moves the address and adds nothing to the history.
    await page.locator('.map-details-scroll').hover()
    await expect(async () => {
      await page.mouse.wheel(0, 500)
      await expect(page).toHaveURL(at('c'), { timeout: 250 })
    }).toPass()
    expect(await length()).toBe(before)

    // A link out of it does, and Back returns to the section it was in.
    await section('c').locator('.node-nav--up .node-link').click()
    await expect(page).toHaveURL(at('b'))
    expect(await length()).toBe(before + 1)
    await page.goBack()
    await expect(page).toHaveURL(at('c'))
    await expect(section('c')).toHaveClass(/--current/)
    await expect(section('c').locator('.node-title')).toBeInViewport()

    // So does a search result.
    await page.getByRole('combobox').fill('Change a')
    await page.getByRole('option', { name: /Change a/ }).first().click()
    await expect(page).toHaveURL(at('a'))
    await page.goBack()
    await expect(page).toHaveURL(at('c'))
    await expect(section('c').locator('.node-title')).toBeInViewport()
  })

  test('a reload leaves the history as it was', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML)
    const length = () => page.evaluate(() => window.history.length)
    const before = await length()
    await page.reload()
    await expect(page.locator('.map-details-title')).toHaveText('E2E Test Graph')
    expect(await length()).toBe(before)
  })

  test('a link that names nothing opens the map, and says so', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML)
    for (const [hash, says] of [['#g/%E0%A4%A', false], ['#g/pr-gone-1', true]] as const) {
      await page.goto('about:blank')
      await page.goto(`/map${hash}`)
      await expect(page.locator('.map-blob')).toHaveCount(1)
      await expect(page).toHaveURL(/\/map(#g\/%E0%A4%A)?$/)
      await expect(page.getByText('The graph this link names is not on this map.')).toHaveCount(says ? 1 : 0)
    }
  })
})

test.describe('Map: graphs that cannot be read', () => {
  const serve = async (page: Page, reply: object) => {
    await createGraph(page, MINIMAL_YAML)
    await page.unroute('**/api/local/graphs')
    await page.route('**/api/local/graphs', (r) => r.fulfill(reply))
    await page.goto('about:blank')
    await page.goto('/map')
  }

  test('a damaged graph is named, and the rest are still on the map', async ({ page }) => {
    const errors: string[] = []
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    await serve(page, { json: { graphs: [
      { id: 'damaged', title: 'Damaged', yaml: 'nodes: [unclosed' },
      { id: 'empty', title: 'Nothing Changed', yaml: 'meta:\n  version: 2\n  title: Nothing Changed\n  start: []\nnodes:\n' },
      { id: 'good', title: 'Good Graph', yaml: MINIMAL_YAML },
    ] } })
    await expect(page.locator('.map-blob', { hasText: 'Good Graph' })).toBeVisible()
    await expect(page.getByText('A graph could not be read: Damaged')).toBeVisible()
    // One with no changes in it opens, with nothing to read.
    await page.getByRole('button', { name: 'Open your library' }).click()
    await page.locator('.map-menu-item', { hasText: 'Nothing Changed' }).click()
    await expect(page.locator('.map-details-title')).toHaveText('Nothing Changed')
    await expect(page.locator('.map-details-section')).toHaveCount(0)
    await expect(page.getByText('There are no changes here to read.')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('a library that fails to load is not an empty one', async ({ page }) => {
    await serve(page, { status: 500, json: { error: 'library unreadable' } })
    await expect(page.getByText('Your graphs could not be loaded (library unreadable)')).toBeVisible()
    await expect(page.getByText(/No graphs yet/)).toHaveCount(0)
  })
})

test.describe('Map: recently opened', () => {
  test('the search box and the drawer list what was opened last first', async ({ page }) => {
    for (const t of ['Graph One', 'Graph Two', 'Graph Three']) await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', t))
    await page.getByRole('button', { name: 'Open your library' }).click()
    await page.locator('.map-menu-item', { hasText: 'Graph Two' }).click()
    await expect(page.locator('.map-details-title')).toHaveText('Graph Two')
    await page.getByRole('combobox', { name: 'Search graphs' }).click()
    await expect(page.getByRole('option').first()).toContainText('Graph Two')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Open your library' }).click()
    await expect(page.locator('.map-menu-item').first()).toContainText('Graph Two')
  })
})

test.describe('Map: getting back out', () => {
  test('show all graphs returns to the opening view and clears the card', async ({ page }) => {
    test.setTimeout(90_000)
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Whole Map A'))
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Whole Map B'))
    await page.goto('/map')

    await page.locator('.map-blob').first().click()
    await expect(page.locator('.map-details')).toBeVisible()
    await settle(page)
    const framed = await page.locator('.map-world').getAttribute('transform')

    await page.getByRole('button', { name: 'Show all graphs' }).click()
    await expect(page.locator('.map-details')).toBeHidden()
    await settle(page)
    const wide = await page.locator('.map-world').getAttribute('transform')
    expect(wide).not.toBe(framed)
    // Both graphs on screen again, which is what "all" means.
    await expect(page.locator('.map-blob')).toHaveCount(2)
  })
})

test.describe('Map: the source pills are gone', () => {
  test('no floating "on this device" / "saved to cloud" pills over the map', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Legend Graph'))
    await page.goto('/map')

    await expect(page.locator('.map-blob')).toHaveCount(1)
    // They served no purpose beside the search box — see MapView.tsx's header. Nothing
    // still filters a source off, so a blob is never dimmed by one either.
    await expect(page.locator('.map-chip')).toHaveCount(0)
    await expect(page.locator('.map-blob', { hasText: 'Legend Graph' })).not.toHaveClass(/map-blob--dimmed/)
  })
})

test.describe('Map: the search box before anything is typed', () => {
  test('offers recent graphs, and picking one flies there', async ({ page }) => {
    test.setTimeout(90_000)
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Suggested One'))
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Suggested Two'))
    await page.goto('/map')

    await page.getByLabel('Search graphs').click()
    const section = page.locator('.map-search-section-label')
    await expect(section.filter({ hasText: 'Recent' })).toBeVisible()
    const hits = page.locator('.map-search-section', { hasText: 'Recent' }).locator('.map-search-hit-title')
    await expect(hits).toContainText(['Suggested Two'])

    await hits.filter({ hasText: 'Suggested One' }).first().click()
    await expect(page.locator('.map-details-title')).toHaveText('Suggested One')
  })
})

test.describe('Map: the sheet on a narrow screen', () => {
  test('the handle expands the sheet to full height, and stays a grip there', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Sheet Graph'))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/map')
    await page.locator('.map-blob').click()
    await expect(page.locator('.map-details')).toBeVisible()

    // Opens at the peek height — two thirds of the screen, not the whole thing.
    const before = (await page.locator('.map-details').boundingBox())!
    expect(before.height).toBeGreaterThan(500)
    expect(before.height).toBeLessThan(600)

    // Swiping up on the handle is the one way to full now — not a tap anywhere on the
    // body, which stays free for scrolling the column (and for the tether to follow it).
    await swipeUpHandle(page)

    await expect.poll(async () => (await page.locator('.map-details').boundingBox())?.height).toBeGreaterThan(before.height + 200)

    // The body no longer means anything to tap once the sheet has nowhere further to go.
    await page.locator('.map-details-title').click()
    const fullHeight = (await page.locator('.map-details').boundingBox())!.height
    expect(fullHeight).toBeGreaterThan(before.height + 200)

    // The same grip is still the control at full height — not an X that would close the
    // graph outright, skipping the height the reader came from.
    await expect(page.locator('.map-details-grip')).toBeVisible()
    await expect(page.getByLabel('Close', { exact: true })).toHaveCount(0)
  })

  test('the pull is the whole strip, not just the dash in the middle of it', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Wide Grip Graph'))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/map')
    await page.locator('.map-blob').click()
    await expect(page.locator('.map-details')).toBeVisible()
    const peek = (await page.locator('.map-details').boundingBox())!.height

    // The handle spans the sheet even though the dash it draws does not. Hovered first,
    // as pullHandle does: the sheet slides up over ~250ms, and a box read before that
    // settles is a position the strip has already moved on from — the press would land
    // below it, on the body, which is not a pull at all.
    await page.locator('.map-details-handle').hover()
    const handle = (await page.locator('.map-details-handle').boundingBox())!
    const sheet = (await page.locator('.map-details').boundingBox())!
    expect(handle.width).toBeGreaterThan(sheet.width - 2)
    const dash = (await page.locator('.map-details-grip').boundingBox())!
    expect(dash.width).toBeLessThan(60)

    // A pull that starts near the left edge — nowhere near the dash — still moves it.
    const x = handle.x + 24
    const y = handle.y + handle.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y - 92, { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => (await page.locator('.map-details').boundingBox())?.height).toBeGreaterThan(peek + 200)
  })

  test('pulling the grip down from full hands back the peek height', async ({ page }) => {
    // The middle step. Full is a height to come back DOWN from, so the reader who opened
    // the sheet to read can have the map again without shutting the graph and picking it
    // off the terrain a second time.
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Mid Step Graph'))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/map')
    await page.locator('.map-blob').click()
    await expect(page.locator('.map-details')).toBeVisible()
    const peek = (await page.locator('.map-details').boundingBox())!.height

    await swipeUpHandle(page)
    await expect.poll(async () => (await page.locator('.map-details').boundingBox())?.height).toBeGreaterThan(peek + 200)

    // Down one step: back to the height it opened at, and still on screen.
    await pullHandle(page, 80)
    await expect.poll(async () => (await page.locator('.map-details').boundingBox())?.height).toBeLessThan(peek + 2)
    await expect(page.locator('.map-details')).toBeVisible()
  })

  test('pulling the grip down from the peek height puts the sheet away', async ({ page }) => {
    // And the step after that. A thing you can pull open is a thing you expect to be able
    // to push shut; the alternative was reaching past the sheet to tap the map, a fiddly
    // target for the thumb already holding the handle.
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Pull Down Graph'))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/map')
    await page.locator('.map-blob').click()
    await expect(page.locator('.map-details')).toBeVisible()

    await pullHandle(page, 80)
    await expect(page.locator('.map-details')).toHaveCount(0)
  })

  test('deselecting closes the sheet, and reselecting reopens it at the peek height', async ({ page }) => {
    // Enough nodes and content that the column genuinely overflows even at the sheet's
    // full height — a bare two-node graph can fit entirely on one screen there, and a
    // column that never needs to scroll never condenses, so "Graph controls" (this
    // test's way of closing) would never appear at all.
    await createGraph(page, `meta:
  title: Reopen Graph
nodes:
  one: { title: "Stop One", short_title: "One", content: "First stop content, long enough to take real space in the column." }
  two: { title: "Stop Two", short_title: "Two", content: "Second stop content, likewise padded out with a full sentence.", parents: [one] }
  three: { title: "Stop Three", short_title: "Three", content: "Third stop content, another full sentence of padding here.", parents: [two] }
  four: { title: "Stop Four", short_title: "Four", content: "Fourth stop content, more padding to guarantee an overflow.", parents: [three] }
`)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/map')
    await page.locator('.map-blob').click()
    await expect(page.locator('.map-details')).toBeVisible()

    // Full height, then closed outright rather than merely collapsed back to a peek.
    const before = (await page.locator('.map-details').boundingBox())!
    await swipeUpHandle(page)
    await expect.poll(async () => (await page.locator('.map-details').boundingBox())?.height).toBeGreaterThan(before.height + 200)

    await condenseBar(page)
    await page.getByLabel('Graph controls').click()
    await page.getByRole('button', { name: 'Close this graph' }).click()
    await expect(page.locator('.map-details')).toHaveCount(0)

    // A fresh selection always opens at the peek — not wherever a much earlier read had
    // left the sheet, which the reader has not even seen the card for yet.
    await page.locator('.map-blob').click()
    await expect(page.locator('.map-details')).toBeVisible()
    const reopened = (await page.locator('.map-details').boundingBox())!
    expect(reopened.height).toBeLessThan(600)
    await expect(page.locator('.map-details-title')).toHaveText('Reopen Graph')
  })
})

test.describe('Map: the column and the count agree', () => {
  // Whatever the bar counts as 1 is the section the column starts with, and the count
  // runs over the whole column, not some shorter route through it.
  test('the first section of the column is 1 of all of them', async ({ page }) => {
    await createGraph(page, `meta:
  title: Agreeing Graph
nodes:
  intro: { title: Intro, content: "Opening text for the graph." }
  core: { title: Core, kind: group, parents: [intro] }
  alpha: { title: Alpha, group: core, parents: [intro], content: "Alpha text." }
  beta: { title: Beta, group: core, parents: [alpha], content: "Beta text." }
  outside: { title: Outside, parents: [intro], content: "Outside text." }
  end: { title: End, parents: [beta, outside], content: "Closing text." }
`)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    await expect(page.locator('.map-details-title')).toHaveText('Agreeing Graph')
    // On the graph itself there is no position to give.
    await expect(page.locator('.map-details-bar-position')).toHaveCount(0)

    const first = await page.locator('.map-details-section').first().getAttribute('data-node-id')
    await page.locator(`.map-svg .map-node[data-node-id="${first}"]`).click()
    await expect(page.locator('.map-details-section--current')).toHaveAttribute('data-node-id', first!)
    await expect(page.locator('.map-details-bar-position'))
      .toHaveText(` · 1 of ${await page.locator('.map-details-section').count()}`)
  })
})

test.describe('Map: the tether reaches the end', () => {
  // The column carries blank space under its last section, sized against the scroller —
  // without it the last section's top never gets above the line that decides what is
  // being read, so the one node every graph ends on was the one node the tether could
  // never hand to the map.
  test('the last section becomes current at the bottom of the scroll', async ({ page }) => {
    const filler = 'Padding sentence to give the column something to scroll through. '.repeat(20)
    await createGraph(page, `meta:
  title: Tail Graph
nodes:
  a: { title: A, content: ${filler} }
  b: { title: B, parents: [a], content: ${filler} }
  last: { title: Last, parents: [b], content: "Short — deliberately, since a last section tall enough to reach the line on its own would prove nothing." }
`)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    await expect.poll(async () => (await page.locator('.map-details').boundingBox())?.x).toBe(0)
    await expect(page.getByRole('button', { name: 'Tethered', exact: true })).toBeVisible()

    const scroller = page.locator('.map-details-scroll')
    await scroller.hover()
    await page.mouse.wheel(0, 20000)

    await expect(page.locator('.map-svg .map-node--selected')).toHaveAttribute('data-node-id', 'last')
    await expect(page.locator('.map-details-section--current')).toHaveAttribute('data-node-id', 'last')
  })
})

test.describe('Map: the tether is on by default', () => {
  // Easy to miss behind a toggle, and the column's most useful habit, so it starts on. A
  // reader who turns it off has said so for this page: it stays off when the panel closes
  // and reopens. Nothing is stored, so a reload starts on again.
  test('starts on, stays off once turned off, and a reload starts on', async ({ page }) => {
    await createGraph(page, MAP_TOUR_YAML)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    const on = page.getByRole('button', { name: 'Tethered', exact: true })
    await expect(on).toHaveAttribute('aria-pressed', 'true')
    await on.click()
    const off = page.getByRole('button', { name: 'Tether', exact: true })
    await expect(off).toHaveAttribute('aria-pressed', 'false')

    // Closed and reopened: still off.
    await page.getByRole('button', { name: 'Show all graphs' }).click()
    await expect(page.locator('.map-details')).toHaveCount(0)
    await page.locator('.map-blob').first().click()
    await expect(page.getByRole('button', { name: 'Tether', exact: true })).toHaveAttribute('aria-pressed', 'false')

    await page.reload()
    await page.locator('.map-blob').first().click()
    await expect(page.getByRole('button', { name: 'Tethered', exact: true })).toHaveAttribute('aria-pressed', 'true')
  })
})

test.describe('Map: the tether latches onto the edge the map is on', () => {
  // The toggle is drawn as a latch: tethered, it runs into the edge between text and map;
  // untethered, it stands off that edge. Beside the map on a wide screen, so the edge is
  // the panel's right one; above the map on a phone, so it is the sheet's top one.
  test('on a wide screen it meets the right edge when on, and stands off it when off', async ({ page }) => {
    await createGraph(page, MAP_TOUR_YAML)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    const panel = page.locator('.map-details')
    await expect.poll(async () => (await panel.boundingBox())?.x).toBe(0)
    const edge = async () => { const b = (await panel.boundingBox())!; return b.x + b.width }
    const right = async (name: string) => { const b = (await page.getByRole('button', { name, exact: true }).boundingBox())!; return b.x + b.width }

    await expect.poll(async () => Math.round(await right('Tethered'))).toBe(Math.round(await edge()))
    await page.getByRole('button', { name: 'Tethered', exact: true }).click()
    await expect.poll(async () => (await edge()) - (await right('Tether'))).toBeGreaterThan(4)
  })

  test('on a phone it hangs from the sheet\'s top edge, and drops clear of it when off', async ({ page }) => {
    await createGraph(page, MAP_TOUR_YAML)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    const sheet = page.locator('.map-details')
    await expect(sheet).toBeVisible()
    // One tether on a phone: the tab. The card's own pill is not offered as well.
    await expect(page.getByRole('button', { name: 'Untether the map from the text' })).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Tethered', exact: true })).toHaveCount(0)
    const tab = page.locator('.map-details-tether-tab')
    await expect(tab).toHaveAttribute('aria-pressed', 'true')
    const top = async () => (await sheet.boundingBox())!.y

    await expect.poll(async () => (await tab.boundingBox())!.y - (await top())).toBeLessThan(2)
    await tab.click()
    await expect(tab).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(async () => (await tab.boundingBox())!.y - (await top())).toBeGreaterThan(4)
  })
})

test.describe('Map: the condensed dropdown', () => {
  // The dropdown reopens the SAME controls component the card renders, and the card is
  // still mounted underneath it — scrolled out of sight, but not gone, because its height
  // is what holds the column's scroll position. So for as long as both are on screen there
  // are two of every action with the same accessible name. The copy nobody can see has to
  // be out of the accessibility tree and out of the focus order, or a screen reader and a
  // Tab key would both walk it.
  test('opening it takes the scrolled-away card out of the focus order', async ({ page }) => {
    const filler = 'Padding sentence to give the column something to scroll through. '.repeat(20)
    await createGraph(page, `meta:
  title: Duplicate Controls Graph
nodes:
  one:
    title: Stop One
    content: ${filler}
  two:
    title: Stop Two
    parents: [one]
    content: ${filler}
`)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    await expect.poll(async () => (await page.locator('.map-details').boundingBox())?.x).toBe(0)

    // Scrolled past the card, so the bar condenses and offers its controls.
    await page.locator('.map-details-scroll').evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight })
    await page.getByLabel('Graph controls').click()
    await expect(page.locator('.map-details-dropdown')).toBeVisible()

    // Both copies are in the DOM — that is the point; only one of them answers to a user.
    await expect(page.locator('.map-place-toolbar')).toHaveCount(2)
    const reachable = await page.evaluate(() => {
      const focusable = (root: Element | null) => {
        const btn = root?.querySelector('button') as HTMLButtonElement | undefined
        if (!btn) return null
        btn.focus()
        return document.activeElement === btn
      }
      return {
        card: focusable(document.querySelector('.map-details-scroll .map-place-toolbar')),
        dropdown: focusable(document.querySelector('.map-details-dropdown .map-place-toolbar')),
      }
    })
    expect(reachable).toEqual({ card: false, dropdown: true })

    // And it comes back the moment the dropdown is put away. Addressed by class, since
    // the open dropdown carries the same "Graph controls" name as the button opening it.
    await page.locator('.map-details-dropdown-toggle').click()
    await expect(page.locator('.map-details-dropdown')).toHaveCount(0)
    const backAgain = await page.evaluate(() => {
      const btn = document.querySelector('.map-details-scroll .map-place-toolbar button') as HTMLButtonElement
      btn.focus()
      return document.activeElement === btn
    })
    expect(backAgain).toBe(true)
  })
})

// A group can name another group as a parent — the schema has always allowed it — but the
// map drew nothing between two regions. deriveViewGraph turns an expanded group into a
// box rather than a node, so the link never reaches the layout's edge list, and the
// terrain showed two places with no road between them.
/** Six regions: a chain with two pairs of siblings hanging off it. `commit` and `async`
 *  have no edge between them and neither does `proof` and `paxos` — they are side by side
 *  because a layout has to put a node's children somewhere, which is exactly the adjacency
 *  a walk over the edges alone would miss. */
const MAP_TINT_YAML = `meta:
  title: Tint Neighbours
nodes:
  seed:
    title: Seed
    short_title: Seed
    content: Start.
${['clocks', 'async', 'commit', 'paxos', 'replica', 'proof']
  .map((id, gi) => {
    const parent = { clocks: '', async: 'clocks', commit: 'clocks', paxos: 'async', replica: 'paxos', proof: 'async' }[id]
    const root = gi === 0 ? 'seed' : `${parent}_1`
    const head = `  ${id}:\n    title: ${id}\n    short_title: ${id}\n    kind: group\n    content: About ${id}.${
      parent ? `\n    parents: [${parent}]` : ''
    }\n`
    const members = Array.from({ length: 5 }, (_, i) =>
      `  ${id}_${i}:\n    title: ${id} ${i}\n    short_title: ${id[0]}${i}\n    group: ${id}\n    parents: [${
        i === 0 ? root : `${id}_${i - 1}`
      }]\n    content: Content ${i}.\n`,
    ).join('')
    return head + members
  })
  .join('')}`

const MAP_REGION_LINK_YAML = `meta:
  title: Region Links
nodes:
  intro:
    title: Intro
    short_title: Intro
    content: Start here.
  north:
    title: North
    short_title: North
    kind: group
    content: What the northern nodes add up to.
    parents: [intro]
  alpha:
    title: Alpha
    short_title: Alpha
    group: north
    parents: [intro]
    content: Alpha content.
  beta:
    title: Beta
    short_title: Beta
    group: north
    parents: [alpha]
    content: Beta content.
  south:
    title: South
    short_title: South
    kind: group
    content: What the southern nodes add up to.
    parents: [north]
  gamma:
    title: Gamma
    short_title: Gamma
    group: south
    parents: [beta]
    content: Gamma content.
  delta:
    title: Delta
    short_title: Delta
    group: south
    parents: [gamma]
    content: Delta content.
`

test.describe('Map: links between regions', () => {
  test('every route arrives with the region names, and none of them leaves later', async ({ page }) => {
    await createGraph(page, MAP_REGION_LINK_YAML)
    await page.goto('/map')
    await expect(page.locator('.map-blob', { hasText: 'Region Links' })).toBeVisible()

    // Overview: no terrain inside the landmass yet, so no routes either.
    await expect(page.locator('.map-group-link')).toHaveCount(0)

    // Region altitude: both regions, and every route the graph has — the one between the
    // two regions AND Intro's into North, whose far end is a node the terrain has not
    // filled in yet. The routes and the two names are the whole of what the map can say
    // here, so holding half of them back for an altitude the reader may never descend to
    // was withholding the shape of the graph.
    await zoomIn(page, 8)
    await expect(page.locator('.map-group-blob')).toHaveCount(2)
    await expect.poll(async () => page.locator('[data-link-from]').count()).toBe(2)

    // Fly down to the nodes: the same routes, now with both ends drawn under them.
    await zoomIn(page, 8)
    await expect(page.locator('.map-node').first()).toBeVisible()
    await expect(page.locator('[data-link-from]')).toHaveCount(2)
  })

  test('touching regions get a land bridge, anchored in both, not a loop out to sea', async ({ page }) => {
    // North and South sit one row apart, so the pad their coastlines are traced with makes
    // them overlap outright. Two things have gone wrong here before. Each region's port
    // lies beyond the other's, and reading that distance unsigned passed an overlap off as
    // open water — which sent a "lane" looping far out around everything in between. And
    // the bridge that replaced it was a stub of fixed length planted between the two
    // ports, which on a bent region could be nowhere near the seam: it read as an ornament
    // dropped on the terrain rather than as a link. A bridge spans the overlap itself, so
    // both of its ends are in the regions it joins.
    await createGraph(page, MAP_REGION_LINK_YAML)
    await page.goto('/map')
    await zoomIn(page, 8)
    await expect(page.locator('.map-group-blob')).toHaveCount(2)
    await expect(page.locator('.map-group-link--causeway').first()).toBeVisible()

    const report = await page.evaluate(() => {
      const blobs = Array.from(document.querySelectorAll('.map-group-blob')) as unknown as SVGGeometryElement[]
      const holds = (b: SVGGeometryElement, q: { x: number; y: number }) => {
        const sp = (b.ownerSVGElement as SVGSVGElement).createSVGPoint()
        sp.x = q.x
        sp.y = q.y
        return b.isPointInFill(sp as unknown as DOMPoint)
      }
      const spans: number[] = []
      let bridges = 0
      let endsAdrift = 0
      for (const g of Array.from(document.querySelectorAll('[data-link-from]'))) {
        const segs = Array.from(g.querySelectorAll('.map-group-link--causeway')) as unknown as SVGGeometryElement[]
        if (segs.length < 2) continue
        bridges++
        const joins = [g.getAttribute('data-link-from') ?? '', g.getAttribute('data-link-to') ?? '']
        const last = segs[segs.length - 1]
        const ends: [string, { x: number; y: number }][] = [
          [joins[0], segs[0].getPointAtLength(0)],
          [joins[1], last.getPointAtLength(last.getTotalLength())],
        ]
        for (const [id, end] of ends) {
          // Only the ends that ARE regions: a crossing can also join a region to a plain
          // node, and that end stands on the node's own rim — which at this altitude is
          // ground the terrain has not drawn in yet.
          if (!blobs.some((b) => b.getAttribute('data-group-id') === id)) continue
          // Anchored: standing on the region it belongs to, not out on open ground.
          const anchored = blobs.some((b) => b.getAttribute('data-group-id') === id && holds(b, end))
          if (!anchored) endsAdrift++
        }
      }
      for (const el of Array.from(document.querySelectorAll('.map-group-link'))) {
        spans.push((el as unknown as SVGPathElement).getTotalLength())
      }
      const bbox = blobs[0].getBBox()
      return { bridges, endsAdrift, spans, bbox: Math.max(bbox.width, bbox.height) }
    })

    expect(report.bridges).toBeGreaterThan(0)
    expect(report.endsAdrift).toBe(0)
    // A stray loop would be an order of magnitude longer than the regions it joins.
    for (const span of report.spans) expect(span).toBeLessThan(report.bbox * 1.5)
  })

  test('opening a region picks out its own routes and puts the rest away', async ({ page }) => {
    await createGraph(page, MAP_REGION_LINK_YAML)
    await page.goto('/map')

    await page.locator('.map-blob').first().click()
    await page.locator('.map-details-scroll .node-link', { hasText: 'North' }).first().click()
    await expect(page.locator('.map-group-blob--selected')).toHaveCount(1)

    // North is an end of every route in this graph, so they all stay lit. Polled rather
    // than read once: selecting flies the camera, and the routes fade in with the
    // terrain it is flying toward.
    const routes = page.locator('.map-group-link')
    const opacities = () =>
      routes.evaluateAll((els) => els.map((e) => Number(getComputedStyle(e.parentElement!).opacity)))
    await expect(routes.first()).toBeVisible()
    await expect.poll(async () => Math.min(...await opacities())).toBeGreaterThan(0.5)

    // Open a node with no region route of its own and they drop back: the reader is
    // asking about that node's own edges, and none of these are one.
    await page.locator('.map-details-scroll .node-link', { hasText: 'Beta' }).first().click()
    await expect.poll(async () => Math.max(...await opacities())).toBeLessThan(0.1)
  })
})

// Five regions hanging off one seed, cross-linked. Two things this shape produces that a
// tidy chain does not: a region whose members pack into a bend, so its bounding-box centre
// is not inside the region at all, and a link whose two ends have other regions between
// them.
const MAP_LANE_DETOUR_YAML = `meta:
  title: Lane Detour
nodes:
  seed:
    title: Seed
    short_title: Seed
    content: Start here.
  epilogue:
    title: Epilogue
    short_title: Epilogue
    content: A plain node built on a whole region.
    parents: [vr]
${[
  // Clocks is built on a lone node and Epilogue is built on a region, so the fixture also
  // carries a route with a plain node at one end — the shore that is a single disc, and
  // that the map holds back until the nodes themselves are drawn.
  { id: 'clocks', n: 5, parents: ['seed'] },
  { id: 'async', n: 6, parents: [] as string[] },
  { id: 'commit', n: 5, parents: ['clocks'] },
  { id: 'paxos', n: 6, parents: ['async', 'commit'] },
  { id: 'vr', n: 5, parents: ['clocks', 'paxos'] },
]
  .map(({ id, n, parents }) => {
    const head = `  ${id}:\n    title: ${id}\n    short_title: ${id}\n    kind: group\n    content: About ${id}.${
      parents.length ? `\n    parents: [${parents.join(', ')}]` : ''
    }\n`
    const members = Array.from({ length: n }, (_, i) => {
      const memberParent = i === 0 ? 'seed' : `${id}_${i - 1}`
      return `  ${id}_${i}:\n    title: ${id} ${i}\n    short_title: ${id[0]}${i}\n    group: ${id}\n    parents: [${memberParent}]\n    content: Content ${i}.\n`
    }).join('')
    return head + members
  })
  .join('')}`

// Five regions strung out in a line, with the link between the two ENDS: three regions sit
// between the route's ports, and none of them is a coast it is allowed to be on.
const MAP_LANE_CHAIN_YAML = `meta:
  title: Lane Chain
nodes:
  seed:
    title: Seed
    short_title: Seed
    content: Start here.
${['clocks', 'async', 'commit', 'paxos', 'vr']
  .map((id, gi, all) => {
    const head = `  ${id}:\n    title: ${id}\n    short_title: ${id}\n    kind: group\n    content: About ${id}.${
      id === 'vr' ? '\n    parents: [clocks]' : ''
    }\n`
    const members = Array.from({ length: 4 }, (_, i) => {
      const parent = i === 0 ? (gi === 0 ? 'seed' : `${all[gi - 1]}_3`) : `${id}_${i - 1}`
      return `  ${id}_${i}:\n    title: ${id} ${i}\n    short_title: ${id[0]}${i}\n    group: ${id}\n    parents: [${parent}]\n    content: Content ${i}.\n`
    }).join('')
    return head + members
  })
  .join('')}`

/** Wait for the routes to stop arriving. `settle` watches the camera, and a still camera
 *  says nothing about detail that is still being fetched and laid out. */
async function settleRoutes(page: import('@playwright/test').Page) {
  let last = -1
  let stable = 0
  for (let i = 0; i < 40 && stable < 3; i++) {
    const n = await page.locator('[data-link-from]').count()
    stable = n === last ? stable + 1 : 0
    last = n
    await page.waitForTimeout(100)
  }
}

/** Two regions with no member-level edge between them. A group-to-group parent never
 *  reaches the layout — deriveViewGraph turns an expanded group into a box, not a node —
 *  so these land as two separate components: two islands, with one link across the water
 *  between them. */
const MAP_ISLANDS_YAML = `meta:
  title: Two Islands
nodes:
  east:
    title: East
    short_title: East
    kind: group
    content: The eastern island.
  west:
    title: West
    short_title: West
    kind: group
    parents: [east]
    content: The western island.
${['east', 'west']
  .map((id) =>
    Array.from({ length: 5 }, (_, i) =>
      `  ${id}_${i}:\n    title: ${id} ${i}\n    short_title: ${id[0]}${i}\n    group: ${id}\n${
        i > 0 ? `    parents: [${id}_${i - 1}]\n` : ''
      }    content: Content ${i}.\n`,
    ).join(''),
  )
  .join('')}`

test.describe('Map: roads on land, lanes on water', () => {
  // Which mark a link gets is decided by the GROUND, not by how far apart its two ends
  // are. Distance answers a different question and answers this one wrong: two regions at
  // opposite ends of one landmass are far apart AND joined by ground the whole way, and
  // reading that as "far apart, so a sea route" sent a dashed lane sailing straight over
  // the terrain between them.
  test('every link across one landmass is a road, standing on the ground it crosses', async ({ page }) => {
    await createGraph(page, MAP_LANE_DETOUR_YAML)
    await page.goto('/map')
    await expect(page.locator('.map-blob').first()).toBeVisible()
    await zoomIn(page, 9)
    await expect.poll(async () => page.locator('.map-group-blob').count()).toBeGreaterThan(1)
    await settle(page)
    await settleRoutes(page)

    const report = await page.evaluate(() => {
      // The landmass, not the two regions. A road used to be asserted to land INSIDE both
      // of the regions it names, which was the only honest thing to ask of it while it
      // spanned the whole distance between them — but a mark that long is a wall down the
      // middle of the ground rather than a crossing of it, so a road with room to spare
      // now draws at its own size and stands in the open ground between the two coasts
      // instead of reaching both. What has to stay true of it either way is that it is on
      // land: that is the claim this whole describe block is about, and the one a lane
      // sailing over the terrain would break.
      const land = document.querySelector('.map-blob-outline') as unknown as SVGGeometryElement
      const svg = (land as unknown as SVGElement).ownerSVGElement as SVGSVGElement
      const onLand = (q: { x: number; y: number }) => {
        const sp = svg.createSVGPoint()
        sp.x = q.x
        sp.y = q.y
        return land.isPointInFill(sp as unknown as DOMPoint)
      }
      let marks = 0
      let lanes = 0
      let endsAdrift = 0
      for (const g of Array.from(document.querySelectorAll('[data-link-from]'))) {
        marks++
        const segs = Array.from(g.querySelectorAll('.map-group-link--causeway')) as unknown as SVGGeometryElement[]
        if (segs.length < 2) { lanes++; continue }
        const last = segs[segs.length - 1]
        const ends = [segs[0].getPointAtLength(0), last.getPointAtLength(last.getTotalLength())]
        for (const end of ends) if (!onLand(end)) endsAdrift++
      }
      return { marks, lanes, endsAdrift }
    })

    expect(report.marks).toBeGreaterThan(0)
    // One island, so not one of them is a sea route.
    expect(report.lanes).toBe(0)
    expect(report.endsAdrift).toBe(0)
  })

  // The link this fixture exists for runs between the two ENDS of a chain, with three
  // regions in between. It used to arc out to sea around the whole landmass; the ground
  // between those two ends is continuous, so the honest mark is a road straight over it.
  //
  // And a SHORT one. Running the whole way from one coast to the other made a mark whose
  // length was almost all the walking between the two regions rather than the crossing of
  // it — a wall down the middle of the ground, and the longer the graph the longer the
  // wall. Where there is ground to put it on, a road is now its own fixed size and stands
  // in that ground instead of reaching both ends of it.
  test('a link between the far ends of a chain is a short bridge on the ground between them', async ({ page }) => {
    await createGraph(page, MAP_LANE_CHAIN_YAML)
    await page.goto('/map')
    await expect(page.locator('.map-blob').first()).toBeVisible()
    await zoomIn(page, 9)
    await expect.poll(async () => page.locator('.map-group-blob').count()).toBeGreaterThan(1)
    await settle(page)
    await settleRoutes(page)

    await expect(page.locator('[data-link-from]')).toHaveCount(1)
    await expect(page.locator('.map-group-link--causeway').first()).toBeVisible()
    const straight = await page.evaluate(() => {
      const segs = Array.from(document.querySelectorAll('.map-group-link--causeway')) as unknown as SVGGeometryElement[]
      const a = segs[0].getPointAtLength(0)
      const last = segs[segs.length - 1]
      const b = last.getPointAtLength(last.getTotalLength())
      const along = segs.reduce((n, s) => n + s.getTotalLength(), 0)
      // A road runs straight: its length along the mark and the distance between its ends
      // are the same number. A detour would not be.
      const land = document.querySelector('.map-blob-outline') as unknown as SVGGeometryElement
      const svg = (land as unknown as SVGElement).ownerSVGElement as SVGSVGElement
      const onLand = (q: { x: number; y: number }) => {
        const sp = svg.createSVGPoint()
        sp.x = q.x
        sp.y = q.y
        return land.isPointInFill(sp as unknown as DOMPoint)
      }
      // Every region on this chain, so the span can be measured against the thing the
      // mark used to be as long as.
      const across = Array.from(document.querySelectorAll('.map-group-blob'))
        .map((b) => {
          const bb = (b as unknown as SVGGraphicsElement).getBBox()
          return Math.max(bb.width, bb.height)
        })
      return {
        along,
        direct: Math.hypot(b.x - a.x, b.y - a.y),
        aground: onLand(a) && onLand(b),
        region: Math.max(...across),
      }
    })
    expect(straight.direct).toBeGreaterThan(0)
    expect(Math.abs(straight.along - straight.direct)).toBeLessThan(straight.direct * 0.05)
    // On the ground it crosses, both ends — a bridge standing in open water would be a
    // lane wearing a road's mark.
    expect(straight.aground).toBe(true)
    // GraphView draws nodes at r=20 in the units these marks live in. A bridge is a few
    // of those; the span it replaced was as long as the regions it ran between.
    expect(straight.along).toBeLessThan(20 * 4)
    expect(straight.along).toBeLessThan(straight.region)
  })

  test('a lane between two islands never touches land', async ({ page }) => {
    await createGraph(page, MAP_ISLANDS_YAML)
    await page.goto('/map')
    await expect(page.locator('.map-blob').first()).toBeVisible()
    await zoomIn(page, 9)
    await expect.poll(async () => page.locator('.map-group-blob').count()).toBe(2)
    await settle(page)
    await settleRoutes(page)

    await expect(page.locator('[data-link-from]')).toHaveCount(1)
    // Two islands: nothing to walk, so the mark is a route through the water.
    await expect(page.locator('.map-group-link--causeway')).toHaveCount(0)

    const report = await page.evaluate(() => {
      // The landmass itself — the same path the reader sees as the coastline, drawn in the
      // same coordinates as the routes over it.
      const land = document.querySelector('.map-blob-outline') as unknown as SVGGeometryElement
      const svg = (land as unknown as SVGElement).ownerSVGElement as SVGSVGElement
      const inLand = (q: { x: number; y: number }) => {
        const sp = svg.createSVGPoint()
        sp.x = q.x
        sp.y = q.y
        return land.isPointInFill(sp as unknown as DOMPoint)
      }
      const halves = Array.from(document.querySelectorAll('.map-group-link')) as unknown as SVGGeometryElement[]
      let sampled = 0
      let aground = 0
      for (const half of halves) {
        const len = half.getTotalLength()
        // The ends are ON the coast by construction; what must be at sea is the run.
        for (let i = 1; i < 24; i++) {
          sampled++
          if (inLand(half.getPointAtLength((len * i) / 24))) aground++
        }
      }
      return { sampled, aground }
    })

    expect(report.sampled).toBeGreaterThan(20)
    expect(report.aground).toBe(0)
  })
})

// Nested regions used to be dropped outright — the layout kept top-level groups only,
// on the grounds that an inner outline drawn on empty ground reads as a second,
// mysterious shape. It does; the answer is to hold it back until the members that make
// it read as containment are on screen, not to refuse it forever.
const MAP_NESTED_YAML = `meta:
  title: Nested Regions
nodes:
  seed:
    title: Seed
    short_title: Seed
    content: Seed content.
  outer:
    title: Outer Region
    short_title: Outer
    kind: group
    content: Outer summary.
    parents: [seed]
  inner:
    title: Inner Region
    short_title: Inner
    kind: group
    group: outer
    content: Inner summary.
  a:
    title: Alpha
    short_title: Alpha
    group: inner
    parents: [seed]
    content: Alpha content.
  b:
    title: Beta
    short_title: Beta
    group: inner
    parents: [a]
    content: Beta content.
  c:
    title: Gamma
    short_title: Gamma
    group: outer
    parents: [b]
    content: Gamma content.
`

test.describe('Map: nested regions', () => {
  test('an inner region waits for the members that explain it, then draws inside its parent', async ({ page }) => {
    await createGraph(page, MAP_NESTED_YAML)
    await page.goto('/map')
    await expect(page.locator('.map-blob', { hasText: 'Nested Regions' })).toBeVisible()

    // Region altitude: the outer region only. The inner one is entirely inside it, so
    // with nothing drawn in either, its outline would be a shape with no explanation.
    await zoomIn(page, 8)
    await expect(page.locator('.map-group-blob')).toHaveCount(1)
    await expect(page.locator('.map-group-label')).toHaveText('OUTER')

    // Node altitude: the inner region arrives with its members, and reads as containment
    // because they are drawn inside it.
    await zoomIn(page, 8)
    await expect(page.locator('.map-node').first()).toBeVisible()
    await expect(page.locator('.map-group-blob')).toHaveCount(2)
    await expect(page.locator('.map-group-label')).toHaveCount(2)

    // Group blobs are kept at full opacity (100% opaque solid fill), washed out with pastel tints
    const opacities = await page.locator('.map-group-blob').evaluateAll((els) =>
      els.map((e) => Number((e as SVGElement).style.fillOpacity)),
    )
    expect(opacities).toEqual([1, 1])
    const fills = await page.locator('.map-group-blob').evaluateAll((els) =>
      els.map((e) => (e as SVGElement).style.fill),
    )
    expect(new Set(fills).size).toBe(2)
  })

  test('selecting the outer region keeps every node inside it lit, however deep', async ({ page }) => {
    await createGraph(page, MAP_NESTED_YAML)
    await page.goto('/map')
    await page.locator('.map-blob').first().click()
    await page.locator('.map-details-scroll .node-link', { hasText: 'Outer' }).first().click()
    await expect(page.locator('.map-group-blob--selected')).toHaveCount(1)
    await settle(page)

    // Alpha sits in Inner, which sits in Outer. Membership was read one level deep, so
    // a node in a sub-region used to dim away when its own outer region was opened.
    await expect.poll(async () =>
      page.locator('.map-node').evaluateAll((els) =>
        els.filter((e) => Number(getComputedStyle(e).opacity) > 0.5).length),
    ).toBeGreaterThan(2)
  })
})

test.describe('Map: hover outline, 45-deg label alignment, and mobile create panel', () => {
  test('node hover shows a translucent outline and lifts with a shadow', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Node Outline Graph'))
    await page.goto('/map')
    await expect(page.locator('.map-blob').first()).toBeVisible()
    await zoomIn(page, 14)
    await expect(page.locator('.map-node').first()).toBeVisible()
    await settle(page)

    const node = page.locator('.map-node').first()
    const nodeBox = (await node.boundingBox())!
    await page.mouse.move(nodeBox.x + nodeBox.width / 2, nodeBox.y + nodeBox.height / 2)
    await expect(page.locator('.map-node--hovered')).toHaveCount(1)
    await expect(page.locator('.map-node--hovered')).toHaveClass(/amb-elevation-1/)

    const [stroke, filter] = await page.locator('.map-node--hovered .map-node-core').evaluate((el) => {
      const style = getComputedStyle(el)
      return [style.stroke, style.filter]
    })
    // Softer than a solid black rim — translucent, so a selection's fully-opaque border
    // still reads as the stronger of the two marks.
    expect(stroke === 'rgba(0, 0, 0, 0.3)').toBe(true)
    expect(filter).toContain('drop-shadow')
  })

  test('group labels are horizontal at zoom out and strictly diagonal when moved out on zoom', async ({ page }) => {
    await createGraph(page, MAP_TINT_YAML)
    await page.goto('/map')
    await expect(page.locator('.map-blob')).toHaveCount(1)
    await settle(page)

    // 1. Initial group altitude (zoom out): labels are horizontal (0°). Reached from the
    // overview a step at a time, stopping at the first altitude that has any.
    await expect.poll(async () => {
      await zoomIn(page, 1)
      await settle(page)
      return page.locator('.map-group-label').count()
    }, { timeout: 20_000 }).toBeGreaterThan(0)

    const initialAngles = await page.evaluate(() => {
      const labels = Array.from(document.querySelectorAll('.map-group-label'))
      return labels.map((l) => {
        const transform = l.getAttribute('transform') || ''
        const match = transform.match(/rotate\(([^,]+)/)
        return match ? parseFloat(match[1]) : 0
      })
    })
    expect(initialAngles.length).toBeGreaterThan(0)
    for (const angle of initialAngles) {
      expect(angle).toBe(0) // Horizontal at zoom out
    }

    // 2. Zoomed in (moved out): labels are strictly at diagonal directions (±45°)
    await zoomIn(page, 8)
    await settle(page)

    const zoomedAngles = await page.evaluate(() => {
      const labels = Array.from(document.querySelectorAll('.map-group-label'))
      return labels.map((l) => {
        const transform = l.getAttribute('transform') || ''
        const match = transform.match(/rotate\(([^,]+)/)
        return match ? parseFloat(match[1]) : 0
      })
    })

    expect(zoomedAngles.length).toBeGreaterThan(0)
    for (const angle of zoomedAngles) {
      // Must be either horizontal (fallback) or strictly diagonal (±45°), no intermediate angles
      const isDiagonal = Math.abs(angle - 45) < 0.01 || Math.abs(angle - (-45)) < 0.01
      const isHorizontal = Math.abs(angle) < 0.01
      expect(isDiagonal || isHorizontal).toBe(true)
    }
  })

  test('selecting a graph, group, or node changes its elevation (drop-shadow), node has no black outline', async ({ page }) => {
    await createGraph(page, MAP_NESTED_YAML)
    await page.goto('/map')
    await expect(page.locator('.map-blob').first()).toBeVisible()

    // 1. Graph selected
    await page.locator('.map-blob').first().click()
    await expect(page.locator('.map-blob-outline--selected')).toHaveCount(1)
    const graphFilter = await page.locator('.map-blob-outline--selected').evaluate((el) => getComputedStyle(el).filter)
    expect(graphFilter).toContain('drop-shadow')

    // 2. Group selected
    await page.locator('.map-details-scroll .node-link', { hasText: 'Outer' }).first().click()
    await expect(page.locator('.map-group-blob--selected')).toHaveCount(1)
    const groupFilter = await page.locator('.map-group-blob--selected').evaluate((el) => getComputedStyle(el).filter)
    expect(groupFilter).toContain('drop-shadow')

    // 3. Node selected
    await page.locator('.map-details-scroll .node-link', { hasText: 'Alpha' }).first().click()
    await expect(page.locator('.map-node--selected')).toHaveCount(1)
    const nodeCore = page.locator('.map-node--selected .map-node-core')
    const nodeFilter = await nodeCore.evaluate((el) => getComputedStyle(el).filter)
    expect(nodeFilter).toContain('drop-shadow')
    const nodeStroke = await nodeCore.evaluate((el) => getComputedStyle(el).stroke)
    expect(nodeStroke).not.toBe('rgb(0, 0, 0)')
  })

  test('graphs and groups maintain 100% opacity always regardless of zoom level', async ({ page }) => {
    await createGraph(page, MAP_NESTED_YAML)
    await page.goto('/map')
    await expect(page.locator('.map-blob').first()).toBeVisible()

    // 1. Overview: graph opacity is 1
    const overviewGraphOpacity = await page.locator('.map-blob path').first().evaluate((el) => Number((el as SVGElement).style.fillOpacity))
    expect(overviewGraphOpacity).toBe(1)

    // 2. Zoom into group altitude: graph and group opacity are both 1
    await zoomIn(page, 8)
    await expect(page.locator('.map-group-blob')).toHaveCount(1)
    const groupAltitudeGraphOpacity = await page.locator('.map-blob path').first().evaluate((el) => Number((el as SVGElement).style.fillOpacity))
    expect(groupAltitudeGraphOpacity).toBe(1)
    const initialGroupFill = await page.locator('.map-group-blob').first().evaluate((el) => (el as SVGElement).style.fill)
    const initialGroupOpacity = await page.locator('.map-group-blob').first().evaluate((el) => Number((el as SVGElement).style.fillOpacity))
    expect(initialGroupOpacity).toBe(1)

    // 3. Zoom deeper into node altitude: graph and group opacity remain 1, and the group
    //    keeps its colour — regions no longer wash out as the nodes arrive
    await zoomIn(page, 8)
    await expect(page.locator('.map-node').first()).toBeVisible()
    const nodeAltitudeGraphOpacity = await page.locator('.map-blob path').first().evaluate((el) => Number((el as SVGElement).style.fillOpacity))
    expect(nodeAltitudeGraphOpacity).toBe(1)
    const zoomedGroupFill = await page.locator('.map-group-blob').first().evaluate((el) => (el as SVGElement).style.fill)
    const zoomedGroupOpacity = await page.locator('.map-group-blob').first().evaluate((el) => Number((el as SVGElement).style.fillOpacity))
    expect(zoomedGroupOpacity).toBe(1)
    expect(zoomedGroupFill).toBe(initialGroupFill)
  })
})


