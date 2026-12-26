import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, OWNER, signedIn, sql, test } from './fixtures'

/** WCAG 2.1 A and AA, the level the panel promises. */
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

const SCREENS = [
  '/all',
  '/all/uptime',
  '/all/errors',
  '/all/traffic',
  '/all/usage',
  '/all/logs',
  '/all/money',
  '/all/costs',
  '/all/incidents',
  '/all/security',
  '/p/kitebox',
  '/p/kitebox/uptime',
  '/p/kitebox/errors',
  '/p/kitebox/traffic',
  '/p/kitebox/usage',
  '/p/kitebox/logs',
  '/p/kitebox/money',
  '/p/kitebox/costs',
  '/p/kitebox/settings',
  '/p/kitebox/errors/setup',
  '/p/kitebox/traffic/setup',
  '/p/kitebox/usage/setup',
  '/settings/general',
  '/settings/members',
  '/settings/channels',
  '/settings/alerts',
  '/settings/groups',
  '/settings/integrations',
  '/settings/api-tokens',
  '/settings/audit',
  '/settings/status-pages',
  '/settings/maintenance',
  '/settings/on-call',
  '/settings/export',
  '/settings/usage',
  '/settings/profile',
]

test('the sign-in page has no WCAG A or AA violations', async ({ page }) => {
  await page.goto('/sign-in', { waitUntil: 'networkidle' })
  expect(await violations(page)).toEqual([])
})

test('the page an alert e-mail\'s "I\'m on it" opens has no WCAG A or AA violations', async ({
  page,
}) => {
  // A changed link shows the page's own "does not work" card, signed out.
  await page.goto('/take?t=changed.link', { waitUntil: 'networkidle' })
  expect(await violations(page)).toEqual([])
})

for (const path of SCREENS) {
  test(`${path} has no WCAG A or AA violations`, async ({ browser, baseURL }) => {
    const page = await signedIn(browser, baseURL ?? '', OWNER.email)
    await page.goto(path, { waitUntil: 'networkidle' })
    expect(await violations(page)).toEqual([])
  })
}

test('an App Store Connect account, its vendor numbers and their dialog have no WCAG A or AA violations', async ({
  browser,
  baseURL,
}) => {
  const id = '00000000-0000-4000-8000-00000000a5c0'
  await sql(
    `insert into connection (id, org_id, integration, name, secrets, key_hint, webhook_token, status, synced_at)
     select $1, org_id, 'app-store-connect', 'App Store Connect', '{}', 'KEY1234567', 'e2e-store', 'ok', now()
     from project limit 1`,
    [id],
  )
  await sql(
    `insert into store_app (connection_id, id, org_id, project_id, name, bundle_id, sku, iap_by)
     select $1, '100000001', org_id, id, 'Kitebox', 'com.example.kitebox', 'KITEBOX', 'revenuecat'
     from project where slug = 'kitebox'`,
    [id],
  )
  // One number that reads and one Apple refused.
  await sql(
    `insert into store_sales (connection_id, vendor_number, read_at, error)
     values ($1, '80000001', now(), null), ($1, '80000002', now(), 'Refused by the store')`,
    [id],
  )
  try {
    const page = await signedIn(browser, baseURL ?? '', OWNER.email)
    await page.goto(`/settings/integrations/${id}`, { waitUntil: 'networkidle' })
    await expect(page.getByText('80000001')).toBeVisible()
    await expect(page.getByText('In-app purchases counted from RevenueCat')).toBeVisible()
    expect(await violations(page)).toEqual([])
    await page.getByRole('button', { name: 'Add vendor number' }).click()
    const dialog = page.getByRole('dialog', { name: 'Add a vendor number' })
    await dialog.getByLabel('Vendor number').fill('not a number')
    await dialog.getByRole('button', { name: 'Check and add' }).click()
    await expect(dialog.getByText('A vendor number has only digits')).toBeVisible()
    expect(await violations(page)).toEqual([])
  } finally {
    await sql('delete from connection where id = $1', [id])
  }
})
