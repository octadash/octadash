import { expect, OWNER, PASSWORD, sql, test } from './fixtures'

test('the first person sets up the install and adds two products', async ({ page }) => {
  const [row] = await sql<{ count: string }>('select count(*) from auth_user')
  expect(Number(row?.count), 'the e2e database must start empty').toBe(0)

  await page.goto('/setup', { waitUntil: 'networkidle' })
  await page.locator('input[name=name]').fill(OWNER.name)
  await page.locator('input[name=email]').fill(OWNER.email)
  await page.locator('input[name=password]').fill(PASSWORD)
  await page.locator('input[name=orgName]').fill('Acme')
  await page.getByRole('button', { name: 'Create account and organization' }).click()
  await page.waitForURL(/\/(all|products|p)\b/)

  for (const name of ['Kitebox', 'Lumen']) {
    await page.goto('/products/new', { waitUntil: 'networkidle' })
    await page.locator('input[name=name]').fill(name)
    await page.getByRole('button', { name: 'Create product' }).click()
    await page.waitForURL(/\/p\/[a-z]/)
  }
  await page.goto('/p/kitebox', { waitUntil: 'networkidle' })
  await expect(page.getByRole('heading', { name: 'Kitebox' }).first()).toBeVisible()
  await page.goto('/all', { waitUntil: 'networkidle' })
  await expect(page.getByText('Lumen').first()).toBeVisible()
})
