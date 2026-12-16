import { defineConfig, devices } from '@playwright/test'

/**
 * The panel end to end, in a real browser, against a fresh database: CI
 * creates one, runs the migrations, builds the apps and starts the panel,
 * the ingest and the worker here, so data a site sends goes the whole way to
 * the screens. The tests share one install and run in file order, one at a
 * time, the way a person would use it: first run, products, people,
 * emergencies, rules, data arriving.
 *
 *   E2E_BASE_URL     an already running install (skips starting the three apps)
 *   E2E_INGEST_URL   its ingest, default http://localhost:4000
 *   PW_CHROMIUM_PATH a Chromium to use instead of Playwright's own
 */
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:3000'
const ingestURL = process.env.E2E_INGEST_URL ?? 'http://localhost:4000'

/**
 * Monitors reach this machine (a closed port stands for a site that is down),
 * and the worker proves its own network works against the panel, not the
 * internet, before it calls anything down.
 */
const local = {
  OCTADASH_UPTIME_ALLOW_PRIVATE: 'true',
  OCTADASH_UPTIME_REFERENCE_URLS: `${baseURL}/sign-in`,
}

export default defineConfig({
  testDir: 'tests',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    locale: 'en-US',
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...devices['Desktop Chrome'],
    launchOptions: process.env.PW_CHROMIUM_PATH
      ? { executablePath: process.env.PW_CHROMIUM_PATH }
      : undefined,
  },
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : [
        {
          command: 'pnpm --filter @octadash/web start',
          url: `${baseURL}/sign-in`,
          env: local,
          timeout: 120_000,
          reuseExistingServer: !process.env.CI,
          stdout: 'pipe',
        },
        {
          command: 'pnpm --filter @octadash/ingest start',
          url: `${ingestURL}/health`,
          timeout: 60_000,
          reuseExistingServer: !process.env.CI,
          stdout: 'ignore',
        },
        {
          command: 'pnpm --filter @octadash/worker start',
          url: 'http://localhost:4100/health',
          env: local,
          timeout: 60_000,
          reuseExistingServer: !process.env.CI,
          stdout: 'ignore',
        },
      ],
})
