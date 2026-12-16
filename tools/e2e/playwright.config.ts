import { defineConfig, devices } from '@playwright/test'

/**
 * The panel end to end, in a real browser, against a fresh database: CI
 * creates one, runs the migrations, builds the panel and starts it here.
 * The tests share one install and run in file order, one at a time, the way
 * a person would use it: first run, products, people, emergencies, rules.
 *
 *   E2E_BASE_URL     an already running panel (skips starting one)
 *   PW_CHROMIUM_PATH a Chromium to use instead of Playwright's own
 */
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:3000'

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
    : {
        command: 'pnpm --filter @octadash/web start',
        url: `${baseURL}/sign-in`,
        timeout: 120_000,
        reuseExistingServer: !process.env.CI,
        stdout: 'pipe',
      },
})
