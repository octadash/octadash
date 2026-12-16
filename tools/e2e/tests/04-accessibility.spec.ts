import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, OWNER, signedIn, test } from './fixtures'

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
