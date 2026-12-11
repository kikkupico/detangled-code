import { expect, test, type Page } from '@playwright/test'
import { SHOWCASE } from '../src/demo/showcase'

/** Every request the page makes to a host other than the one serving it. */
function offsiteRequests(page: Page, origin: string): string[] {
  const seen: string[] = []
  page.on('request', (r) => { if (new URL(r.url()).origin !== origin) seen.push(r.url()) })
  return seen
}

test('the landing page lists every showcase pull request, linked into the demo', async ({ page, baseURL }) => {
  const offsite = offsiteRequests(page, baseURL!)
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('dependency order')
  const cards = page.locator('a.pr')
  await expect(cards).toHaveCount(SHOWCASE.length)
  await expect(cards.first()).toHaveAttribute('href', `/map#g/${SHOWCASE[0].id}`)
  await page.waitForLoadState('networkidle')
  expect(offsite).toEqual([])
})

test('the demo map opens with the showcase on it and no server behind it', async ({ page, baseURL }) => {
  const offsite = offsiteRequests(page, baseURL!)
  await page.goto('/map')
  await expect(page.getByText(`${SHOWCASE.length} graphs`)).toBeVisible()
  await page.getByRole('button', { name: 'Open your library' }).click()
  await expect(page.getByText('A demo: these pull requests were analysed ahead of time')).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(offsite).toEqual([])
})

test('a showcase card opens its pull request on the map', async ({ page }) => {
  await page.goto('/')
  await page.locator('a.pr').first().click()
  await expect(page).toHaveURL(new RegExp(`/map#g/${SHOWCASE[0].id}`))
  await expect(page.locator('.map-details-title')).toContainText('composeHandlers()')
})

test('an unknown path is a 404 page, not the app', async ({ page }) => {
  const resp = await page.goto('/no-such-page')
  expect(resp?.status()).toBe(404)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Nothing here.')
})
