import { expect, OWNER, signedIn, test } from './fixtures'

test('an owner opens an emergency by hand, adds a note and closes it', async ({
  browser,
  baseURL,
}) => {
  const owner = await signedIn(browser, baseURL ?? '', OWNER.email)
  await owner.goto('/all/incidents', { waitUntil: 'networkidle' })
  await owner.getByRole('button', { name: 'Open an incident' }).first().click()
  const dialog = owner.getByRole('dialog')
  await dialog.locator('select[name=product]').selectOption({ label: 'Kitebox' })
  await dialog.getByLabel('What is happening').fill('Checkout charges twice')
  await dialog.getByRole('button', { name: 'Open incident' }).click()
  await owner.waitForURL(/\/p\/kitebox\/emergencies\/[0-9a-f-]{36}/)
  await owner.waitForLoadState('networkidle')
  await expect(owner.getByRole('heading', { name: /Checkout charges twice/ }).first()).toBeVisible()
  // "I'm on it" was ticked in the dialog, so the timeline says who took it.
  await expect(owner.getByText(/Ana Owner pressed/).first()).toBeVisible()

  await owner.getByRole('textbox', { name: /Add a note/ }).fill('Refunds are going out.')
  await owner.getByRole('button', { name: 'Add note' }).click()
  await expect(owner.getByText('Refunds are going out.').first()).toBeVisible()

  await owner.getByRole('button', { name: 'Close anyway' }).click()
  const close = owner.getByRole('alertdialog')
  await close.locator('textarea[name=note]').fill('Fixed in the payment service.')
  await close.getByRole('button', { name: 'Close anyway' }).click()
  await expect(close).toBeHidden()
  await expect(owner.getByText('Fixed in the payment service.').first()).toBeVisible()
  await expect(owner.getByRole('button', { name: 'Close anyway' })).toHaveCount(0)
})
