import { defineConfig, devices } from '@playwright/test'

// The website build (`vite build --mode site`): the landing page and the demo map, served
// the way Cloudflare serves them, by the Cloudflare Vite plugin's preview (workerd, with
// the asset routing in cloudflare.config.ts). The viewer's own suite is playwright.config.ts.
const PORT = process.env.SITE_E2E_PORT ?? '5318'
const ORIGIN = `http://localhost:${PORT}`

export default defineConfig({
  testDir: './site-e2e',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [['list']],
  use: { baseURL: ORIGIN },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npx vite build --mode site && npx vite preview --mode site --port ${PORT} --strictPort`,
    url: ORIGIN,
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
