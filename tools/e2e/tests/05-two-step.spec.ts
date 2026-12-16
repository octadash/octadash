import { acceptInvitation, expect, invitationId, OWNER, signedIn, sql, test } from './fixtures'

// Last on purpose: it turns on two-step sign-in for the owner, which changes how they sign in.
test.afterAll(async () => {
  await sql('update organization_settings set require_two_factor = false')
  await sql(`update auth_user set "twoFactorEnabled" = false where email = $1`, [OWNER.email])
})

test('an owner requires two-step sign-in, and a member sees only how to turn it on', async ({
  browser,
  baseURL,
}) => {
  const owner = await signedIn(browser, baseURL ?? '', OWNER.email)
  await owner.goto('/settings/general', { waitUntil: 'networkidle' })
  const card = owner.getByRole('region', { name: 'Two-step sign-in' })
  await expect(card).toContainText('Ana Owner')

  // With only a password, the owner can't require it: that would lock them out.
  await card.getByRole('switch').click()
  await card.getByRole('button', { name: 'Save' }).click()
  await expect(card).toContainText('Turn on two-step sign-in for yourself first')

  // With an authenticator app (set here directly: the code changes every 30 seconds), they can.
  await sql(`update auth_user set "twoFactorEnabled" = true where email = $1`, [OWNER.email])
  await owner.reload({ waitUntil: 'networkidle' })
  await card.getByRole('switch').click()
  await card.getByRole('button', { name: 'Save' }).click()
  await expect(card).toContainText('Required for everyone in this organization.')

  await owner.goto('/settings/members', { waitUntil: 'networkidle' })
  await owner.getByRole('button', { name: /^Invite/ }).click()
  const dialog = owner.getByRole('dialog')
  await dialog.locator('input[name=email]').fill('member@example.com')
  await dialog.locator('select[name=role]').selectOption('member')
  await dialog.getByRole('button', { name: 'Send invitation' }).click()
  await expect.poll(() => invitationId('member@example.com').catch(() => null)).toBeTruthy()

  const invite = await acceptInvitation(browser, baseURL ?? '', 'member@example.com', 'Max Member')
  await invite.accept()
  const member = invite.page
  await member.goto('/p/kitebox', { waitUntil: 'networkidle' })
  await expect(member.getByRole('heading', { name: 'Turn on two-step sign-in' })).toBeVisible()
  await expect(member.getByRole('button', { name: 'Add passkey' })).toBeVisible()

  // Once the member has an app code, the panel opens.
  await sql(`update auth_user set "twoFactorEnabled" = true where email = 'member@example.com'`)
  await member.reload({ waitUntil: 'networkidle' })
  await expect(member.getByRole('heading', { name: 'Turn on two-step sign-in' })).toHaveCount(0)

  // The owner resets it for a lost phone: the gate is back.
  await owner.reload({ waitUntil: 'networkidle' })
  const row = owner.getByRole('row', { name: /Max Member/ })
  await expect(row).toContainText('App code')
  await row.getByRole('button').last().click()
  await owner.getByRole('menuitem', { name: 'Reset two-step sign-in' }).click()
  await owner.getByRole('alertdialog').getByRole('button', { name: /Reset/ }).click()
  await expect(row).toContainText('Off')
  await member.reload({ waitUntil: 'networkidle' })
  await expect(member.getByRole('heading', { name: 'Turn on two-step sign-in' })).toBeVisible()
})
