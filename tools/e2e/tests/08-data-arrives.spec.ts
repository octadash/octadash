import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, OWNER, signedIn, sql, test } from './fixtures'

/**
 * Data goes the whole way: a site with the script sends page views, an event
 * and an error, a server sends a log over OpenTelemetry, a monitor finds a
 * site down. The ingest takes each one, the worker writes it, and the panel
 * shows it on the screen where a person would look. Then the same screens,
 * now full, are checked for WCAG A and AA like the empty ones in 04.
 */

const INGEST = process.env.E2E_INGEST_URL ?? 'http://localhost:4000'
/**
 * A *.localhost name: the browser treats it as this machine, so a page on it
 * may load the ingest on localhost once allowed (Local Network Access), and
 * the script still counts it, since only localhost itself is skipped.
 */
const SITE = 'http://shop.localhost'
/** A desktop Chrome, so the visit is not counted as a bot. */
const VISITOR_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
/** Nothing listens here: a monitor on it is a site that is down. */
const DOWN_URL = 'http://127.0.0.1:4999/'

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']

async function violations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  return violations.map((v) => ({
    rule: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')}: ${n.html.slice(0, 200)}`),
  }))
}

/** Reloads a screen until the text shows: the worker writes in batches. */
async function shows(page: Page, path: string, text: string | RegExp, timeout = 60_000) {
  await expect(async () => {
    await page.goto(path, { waitUntil: 'networkidle' })
    await expect(page.getByText(text).first()).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout, intervals: [1_000, 2_000, 3_000] })
}

function sitePage(path: string) {
  return `<!doctype html>
<html lang="en">
  <head>
    <title>Kitebox ${path}</title>
    ${snippet}
  </head>
  <body>
    <h1>Kitebox ${path}</h1>
    <a href="/pricing">Pricing</a>
    <button id="buy" onclick="window.octadash.track('plan_chosen', { plan: 'team' })">Choose team</button>
    <button id="break" onclick="setTimeout(function () { throw new Error('Checkout button broke') })">Pay</button>
  </body>
</html>`
}

let key = ''
let snippet = ''

// Each step needs the one before: the key, then data, then the monitor.
test.describe
  .serial('data arrives', () => {
    test('a new source gets a key', async ({ browser, baseURL }) => {
      const owner = await signedIn(browser, baseURL ?? '', OWNER.email)
      await owner.goto('/p/kitebox/traffic/setup', { waitUntil: 'networkidle' })
      await owner.getByRole('link', { name: 'Add source' }).first().click()
      const dialog = owner.getByRole('dialog')
      await dialog.locator('input[name=name]').fill('Kitebox site')
      await dialog.getByRole('button', { name: 'Add source' }).click()
      await owner.waitForURL(/source=/)
      // The code a person copies from the screen is the code the site runs.
      const code = owner.getByText(/^<script defer src=.+ data-key=/).first()
      snippet = (await code.innerText()).replace(/\s+/g, ' ').trim()
      expect(snippet).toMatch(/^<script defer src="[^"]+" data-key="[a-f0-9]{32}"><\/script>$/)
      key = /data-key="([a-f0-9]{32})"/.exec(snippet)?.[1] ?? ''
    })

    test('a visit, an event, an error and a log reach their screens', async ({
      browser,
      baseURL,
      request,
    }) => {
      test.setTimeout(180_000)
      const visitor = await browser.newContext({
        userAgent: VISITOR_AGENT,
        locale: 'en-US',
        permissions: ['local-network-access'],
      })
      await visitor.route(`${SITE}/**`, (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: sitePage(new URL(route.request().url()).pathname),
        }),
      )
      const site = await visitor.newPage()
      const sent = site.waitForResponse(
        (r) => r.url().startsWith(INGEST) && r.request().method() === 'POST',
      )
      await site.goto(`${SITE}/`, { waitUntil: 'networkidle' })
      expect((await sent).ok()).toBe(true)
      await site.getByRole('link', { name: 'Pricing' }).click()
      await site.waitForURL(`${SITE}/pricing`)
      await site.waitForFunction(
        () => typeof (window as { octadash?: unknown }).octadash === 'object',
      )
      await site.getByRole('button', { name: 'Choose team' }).click()
      await site.getByRole('button', { name: 'Pay' }).click()
      await site.waitForTimeout(1_000)
      await visitor.close()

      const log = await request.post(`${INGEST}/v1/logs`, {
        headers: { 'x-octadash-key': key },
        data: {
          resourceLogs: [
            {
              resource: {
                attributes: [{ key: 'service.name', value: { stringValue: 'kitebox-api' } }],
              },
              scopeLogs: [
                {
                  logRecords: [
                    {
                      timeUnixNano: `${Date.now()}000000`,
                      severityNumber: 17,
                      severityText: 'ERROR',
                      body: { stringValue: 'Payment provider timed out' },
                    },
                  ],
                },
              ],
            },
          ],
        },
      })
      expect(log.ok()).toBe(true)

      const owner = await signedIn(browser, baseURL ?? '', OWNER.email)
      await shows(owner, '/p/kitebox/traffic', '/pricing')
      await shows(owner, '/p/kitebox/usage', 'plan_chosen')
      await shows(owner, '/p/kitebox/errors', 'Checkout button broke')
      await shows(owner, '/p/kitebox/logs', 'Payment provider timed out')
    })

    test('a site that goes down opens an emergency', async ({ browser, baseURL }) => {
      test.setTimeout(240_000)
      const owner = await signedIn(browser, baseURL ?? '', OWNER.email)
      // Tell at once instead of after 2 minutes down, so the strip shows within
      // the test (Settings › Alert rules; opening it seeds the rules).
      await owner.goto('/settings/alerts', { waitUntil: 'networkidle' })
      // Only this install's organization: the worker's hourly checks can seed
      // rules for organizations the integration tests left in ClickHouse.
      const changed = await sql(
        `update alert_rule set params = '{"minutes":0}'
       where kind = 'monitor_down' and project_id is null
         and org_id in (select org_id from project where slug = 'kitebox') returning id`,
      )
      expect(changed).toHaveLength(1)
      await owner.goto('/p/kitebox/uptime/new', { waitUntil: 'networkidle' })
      await owner.locator('input[name=name]').fill('Checkout')
      await owner.locator('input[name=url]').fill(DOWN_URL)
      await owner.getByRole('button', { name: 'Add monitor' }).click()
      await owner.waitForURL((u) => !u.pathname.endsWith('/new'))
      // Three failed checks, 20 seconds apart, open it.
      await shows(owner, '/p/kitebox/uptime', /Checkout/, 30_000)
      await shows(owner, '/all/incidents', /Checkout is down/, 180_000)
      // The strip on top of every screen, whatever product is picked.
      await owner.goto('/p/lumen', { waitUntil: 'networkidle' })
      const strip = owner.getByRole('region', { name: 'Emergencies' })
      await expect(strip).toContainText('Kitebox is down')
      await expect(strip).toContainText('Monitor “Checkout”: Connection refused')
      await expect(strip.getByRole('button', { name: "I'm on it" })).toBeVisible()
    })
  })

for (const path of [
  '/p/kitebox/traffic',
  '/p/kitebox/usage',
  '/p/kitebox/errors',
  '/p/kitebox/logs',
  '/p/kitebox/uptime',
  '/all/incidents',
  '/all',
]) {
  test(`${path} with data has no WCAG A or AA violations`, async ({ browser, baseURL }) => {
    const page = await signedIn(browser, baseURL ?? '', OWNER.email)
    await page.goto(path, { waitUntil: 'networkidle' })
    expect(await violations(page)).toEqual([])
  })
}
