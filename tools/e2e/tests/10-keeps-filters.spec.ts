import type { Page } from '@playwright/test'
import { expect, OWNER, signedIn, test } from './fixtures'

/**
 * The period and the filters a person picked go along when they switch
 * products or areas. Runs after 08, so Kitebox has traffic.
 */

const period = (page: Page) => page.getByRole('navigation', { name: 'Period' })

async function switchTo(page: Page, product: string) {
  await page.getByRole('button', { name: /^Product: / }).click()
  await page.getByRole('link', { name: product, exact: true }).last().click()
}

test('the period chosen stays when switching products and areas', async ({ browser, baseURL }) => {
  const page = await signedIn(browser, baseURL ?? '', OWNER.email)
  await page.goto('/p/kitebox', { waitUntil: 'networkidle' })
  await expect(period(page).getByRole('link', { name: '24h' })).toHaveAttribute('aria-current')

  await period(page).getByRole('link', { name: '30d' }).click()
  await page.waitForURL('**/p/kitebox?period=30d')
  await switchTo(page, 'Lumen')
  await page.waitForURL('**/p/lumen?period=30d')
  await expect(period(page).getByRole('link', { name: '30d' })).toHaveAttribute('aria-current')

  // 30 days is the default of Traffic and still goes on to pages where it is not.
  await page.goto('/p/kitebox/traffic?period=7d&f=country:BR', { waitUntil: 'networkidle' })
  await period(page).getByRole('link', { name: '30d' }).click()
  await page.waitForURL(/kitebox\/traffic\?period=30d/)
  await switchTo(page, 'Lumen')
  await page.waitForURL(/lumen\/traffic\?period=30d&f=country%3ABR/)
  await page.getByRole('link', { name: 'Errors', exact: true }).first().click()
  await page.waitForURL('**/p/lumen/errors?period=30d')
  await page.context().close()
})
