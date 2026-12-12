import { expect, test, type Page } from '@playwright/test'
import { SHOWCASE } from '../src/demo/showcase'

/** Every request the page makes to a host other than the one serving it, or the
 *  allowed ones. */
function offsiteRequests(page: Page, origin: string, allowed: string[] = []): string[] {
  const seen: string[] = []
  page.on('request', (r) => {
    const o = new URL(r.url()).origin
    if (o !== origin && !allowed.includes(o)) seen.push(r.url())
  })
  return seen
}

/** The landing page's screenshots are served from R2 (scripts/landing-shots.mjs). The demo
 *  itself, like the viewer, fetches from nowhere but its own origin. */
const ASSETS = 'https://assets.detangled.dev'

test('the landing page lists every showcase pull request, linked into the demo', async ({ page, baseURL }) => {
  const offsite = offsiteRequests(page, baseURL!, [ASSETS])
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('dependency order')
  const cards = page.locator('a.pr')
  await expect(cards).toHaveCount(SHOWCASE.length)
  await expect(cards.first()).toHaveAttribute('href', `/map#g/${SHOWCASE[0].id}`)
  await page.waitForLoadState('networkidle')
  expect(offsite).toEqual([])
})

test('every image on the landing page loads', async ({ page }) => {
  await page.goto('/')
  const images = page.locator('img')
  expect(await images.count()).toBeGreaterThan(1)
  for (const img of await images.all()) {
    await img.scrollIntoViewIfNeeded()
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0)
  }
})

test('the landing page stays light when the system is dark', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  expect(bg).toBe('rgb(244, 244, 245)')
})

test('the demo map opens with the showcase on it and no server behind it', async ({ page, baseURL }) => {
  const offsite = offsiteRequests(page, baseURL!)
  const data = page.waitForResponse((r) => new URL(r.url()).pathname === '/demo/graphs.json')
  await page.goto('/map')
  expect((await data).status()).toBe(200)
  await expect(page.getByText(`${SHOWCASE.length} graphs`)).toBeVisible()
  // Held in memory: the browser keeps nothing.
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([])
  await page.getByRole('button', { name: 'Open your library' }).click()
  await expect(page.getByText('A demo: these pull requests were analysed ahead of time')).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(offsite).toEqual([])
})

// detangled.dev once served an older detangled, whose data can still fill most of a
// returning visitor's storage for the origin. The demo used to copy its graphs into that
// storage and showed only the ones that fitted; it must show them all whatever is left.
test('the demo shows every pull request even when storage is full', async ({ page }) => {
  await page.goto('/map')
  await page.evaluate(() => {
    localStorage.clear()
    const chunk = 'x'.repeat(256 * 1024)
    for (let i = 0; ; i++) {
      try { localStorage.setItem(`detangled:leftover-${i}`, chunk) } catch { break }
    }
    // Room for a little, never for a graph.
    for (let i = 0; i < 4; i++) localStorage.removeItem(`detangled:leftover-${i}`)
    const small = 'x'.repeat(1024)
    for (let i = 0; ; i++) {
      try { localStorage.setItem(`detangled:leftover-small-${i}`, small) } catch { break }
    }
  })
  await page.reload()
  await expect(page.getByText(`${SHOWCASE.length} graphs`)).toBeVisible()
  await expect(page.locator('.map-blob')).toHaveCount(SHOWCASE.length)
  // And each opens, the last of them included.
  await page.goto(`/map#g/${SHOWCASE[SHOWCASE.length - 1].id}`)
  await expect(page.locator('.map-details-title')).toContainText(SHOWCASE[SHOWCASE.length - 1].graphTitle.slice(0, 20))
})

test('a showcase card opens its pull request on the map', async ({ page }) => {
  await page.goto('/')
  await page.locator('a.pr').first().click()
  await expect(page).toHaveURL(new RegExp(`/map#g/${SHOWCASE[0].id}`))
  await expect(page.locator('.map-details-title')).toContainText(SHOWCASE[0].graphTitle.slice(0, 20))
})

test('an unknown path is a 404 page, not the app', async ({ page }) => {
  const resp = await page.goto('/no-such-page')
  expect(resp?.status()).toBe(404)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Nothing here.')
})
