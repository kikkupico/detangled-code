import { defineConfig, devices } from '@playwright/test'

// The viewer is a static SPA, so the suite runs against Vite's dev server alone. The API
// `detangled` serves (/api/local/graphs, /api/prs/...) is mocked per test with page.route,
// and e2e/helpers.ts adds the token the real server writes into the page.
//
// Not 5173: an existing server on the port is adopted, and 5173 is every Vite project's
// default, so the suite would quietly run against some other app. Set E2E_PORT to choose.
const PORT = process.env.E2E_PORT ?? '5317'
const ORIGIN = `http://localhost:${PORT}`

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [['list']],
  use: {
    baseURL: ORIGIN,
    trace: 'on-first-retry',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    command: `npm run dev -- --port ${PORT} --strictPort`,
    url: ORIGIN,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
})
