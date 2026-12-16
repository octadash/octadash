import { acceptInvitation, expect, invitationId, OWNER, signedIn, test } from './fixtures'

test('a viewer limited to one product sees only it and changes nothing', async ({
  browser,
  baseURL,
}) => {
  const owner = await signedIn(browser, baseURL ?? '', OWNER.email)
  await owner.goto('/settings/members', { waitUntil: 'networkidle' })
  await owner.getByRole('button', { name: /^Invite/ }).click()
  const dialog = owner.getByRole('dialog')
  await dialog.locator('input[name=email]').fill('viewer@example.com')
  await dialog.locator('select[name=role]').selectOption('viewer')
  await dialog.getByText('Only these', { exact: true }).click()
  await dialog.getByText('Kitebox').click()
  await dialog.getByRole('button', { name: 'Send invitation' }).click()
  await expect.poll(() => invitationId('viewer@example.com').catch(() => null)).toBeTruthy()

  const invite = await acceptInvitation(browser, baseURL ?? '', 'viewer@example.com', 'Vic Viewer')
  await expect(invite.page.getByText('Kitebox')).toBeVisible()
  await invite.accept()
  const viewer = invite.page

  await viewer.goto('/all', { waitUntil: 'networkidle' })
  await expect(viewer.getByRole('main')).toContainText('Kitebox')
  await expect(viewer.getByRole('main')).not.toContainText('Lumen')
  expect((await viewer.goto('/p/lumen'))?.status()).toBe(404)
  expect((await viewer.goto('/p/kitebox'))?.status()).toBe(200)
  // The organization's own settings cover every product: a limited person goes to their profile.
  await viewer.goto('/settings/channels')
  await expect(viewer).toHaveURL(/\/settings\/profile/)
  // A viewer only reads: no way to open or take an emergency.
  await viewer.goto('/all/incidents', { waitUntil: 'networkidle' })
  await expect(viewer.getByRole('button', { name: 'Open an incident' })).toHaveCount(0)

  await owner.goto('/settings/members', { waitUntil: 'networkidle' })
  const row = owner.getByRole('row', { name: /Vic Viewer/ })
  await expect(row).toContainText('Kitebox')
})
