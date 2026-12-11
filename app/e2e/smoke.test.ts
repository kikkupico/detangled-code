import { test, expect } from '@playwright/test'
import { MINIMAL_YAML, createGraph } from './helpers'

test('the map opens with no graphs and says how to get one', async ({ page }) => {
  await page.goto('/map')
  await expect(page.getByText(/detangled --open/)).toBeVisible()
})

test('a graph served by the CLI opens in the explorer', async ({ page }) => {
  await createGraph(page, MINIMAL_YAML)
  await expect(page.locator('svg').first()).toBeVisible({ timeout: 10_000 })
  await expect(page.getByText('This is the root node of a test graph.')).toBeVisible()
})

test('the page makes no request to any other host', async ({ page }) => {
  const foreign: string[] = []
  page.on('request', (r) => {
    const u = new URL(r.url())
    if (u.protocol !== 'data:' && u.protocol !== 'blob:' && u.hostname !== 'localhost') foreign.push(r.url())
  })
  await createGraph(page, MINIMAL_YAML)
  await page.goto('/map')
  await page.waitForLoadState('networkidle')
  expect(foreign).toEqual([])
})
