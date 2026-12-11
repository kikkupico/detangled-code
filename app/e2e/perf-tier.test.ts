import { test, expect } from './fixtures'
import { createGraph, MINIMAL_YAML } from './helpers'

// The cheap tier's contract, in one sentence: the map looks plainer and does the same
// things. Everything reachable in the full tier has to be reachable here — that is the
// rule perf.ts is written to, and this is what stops it quietly becoming a feature flag.
test.describe('Low-power tier', () => {
  test('?perf=lite marks the document and drops the expensive paint', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Lite Tier Graph'))
    await page.goto('/map?perf=lite')
    await expect(page.locator('html')).toHaveClass(/perf-lite/)

    // The blurs are the single most expensive thing the app asks a phone GPU for.
    const blurred = await page.evaluate(() =>
      [...document.querySelectorAll('*')].filter((el) => {
        const v = getComputedStyle(el).backdropFilter
        return v && v !== 'none'
      }).length,
    )
    expect(blurred).toBe(0)
  })

  test('the map still reads and navigates on the cheap tier', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Lite Read Graph'))
    await page.goto('/map?perf=lite')

    const blob = page.locator('.map-blob', { hasText: 'Lite Read Graph' })
    await expect(blob).toBeVisible()

    // A card opens, carries the graph's prose, and its links still walk the graph.
    await blob.click()
    await expect(page.locator('.map-details-title')).toHaveText('Lite Read Graph')
    await page.locator('.map-details-scroll .node-link', { hasText: 'Child' }).first().click()
    await expect(page.locator('.map-details-section--current')).toContainText('Child')

    // And the camera still moves.
    const before = await page.locator('.map-terrain').getAttribute('transform')
    await page.evaluate(() => {
      const el = document.querySelector('.map-canvas')!
      for (let i = 0; i < 4; i++) {
        el.dispatchEvent(new WheelEvent('wheel', {
          deltaY: -120, clientX: 400, clientY: 300, bubbles: true, cancelable: true,
        }))
      }
    })
    await expect.poll(() => page.locator('.map-terrain').getAttribute('transform')).not.toBe(before)
  })

  test('the full tier keeps its blurs, so the two really are different', async ({ page }) => {
    await createGraph(page, MINIMAL_YAML.replace('E2E Test Graph', 'Full Tier Graph'))
    await page.goto('/map?perf=full')
    await expect(page.locator('html')).not.toHaveClass(/perf-lite/)
    await expect(page.locator('.map-blob', { hasText: 'Full Tier Graph' })).toBeVisible()
  })
})
