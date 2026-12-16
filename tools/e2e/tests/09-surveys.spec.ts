import AxeBuilder from '@axe-core/playwright'
import { expect, OWNER, signedIn, sql, test } from './fixtures'

/**
 * A multiple choice survey for one page: made in the panel, shown by the
 * script only on that page, answered by a visitor, counted on Surveys. Runs
 * after 08, whose source "Kitebox site" it uses.
 */

const INGEST = process.env.E2E_INGEST_URL ?? 'http://localhost:4000'
const SITE = 'http://shop.localhost'
const VISITOR_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

test('a survey for one page is asked there, and its answer is counted', async ({
  browser,
  baseURL,
  request,
}) => {
  test.setTimeout(240_000)
  // Starts clean when run again on the same install.
  await sql('delete from survey')
  const [source] = await sql<{ public_key: string }>(
    `select k.public_key from source_key k join source s on s.id = k.source_id
      where s.name = 'Kitebox site' and k.revoked_at is null`,
  )
  const key = source?.public_key ?? ''
  expect(key).toMatch(/^[a-f0-9]{32}$/)

  const owner = await signedIn(browser, baseURL ?? '', OWNER.email)
  await owner.goto('/p/kitebox/usage/surveys', { waitUntil: 'networkidle' })
  await owner.getByRole('button', { name: 'New survey' }).first().click()
  const dialog = owner.getByRole('dialog')
  await dialog.locator('select[name=kind]').selectOption('choice')
  await dialog.locator('textarea[name=question]').fill('What almost stopped you?')
  await dialog.locator('textarea[name=options]').fill('Price\nMissing features\nNothing')
  await dialog.locator('input[name=page]').fill('/pricing*')
  await dialog.locator('input[name=afterDays]').fill('0')
  await dialog.getByLabel('Show on the site now').check()
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toBeHidden()
  await expect(owner.getByText('Only on /pricing*.')).toBeVisible()

  // The ingest keeps a key's settings for a minute: wait until it lists the survey.
  const surveysAt = async (path: string) => {
    const res = await request.post(`${INGEST}/o/v1/events`, {
      data: {
        key,
        events: [{ event: 'e2e_probe', properties: { $current_url: `${SITE}${path}` } }],
      },
    })
    return ((await res.json()) as { surveys?: { question: string }[] }).surveys ?? []
  }
  await expect(async () => {
    expect((await surveysAt('/pricing')).map((s) => s.question)).toContain(
      'What almost stopped you?',
    )
  }).toPass({ timeout: 90_000, intervals: [5_000] })
  expect((await surveysAt('/')).map((s) => s.question)).not.toContain('What almost stopped you?')

  const visitor = await browser.newContext({
    userAgent: VISITOR_AGENT,
    locale: 'en-US',
    permissions: ['local-network-access'],
  })
  await visitor.route(`${SITE}/**`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><head><title>Kitebox</title>
        <script defer src="${INGEST}/o/v1/script.js" data-key="${key}" data-feedback-button="off"></script>
        </head><body><h1>Kitebox ${new URL(route.request().url()).pathname}</h1>
        <a href="/pricing">Pricing</a></body></html>`,
    }),
  )
  const site = await visitor.newPage()
  await site.goto(`${SITE}/`, { waitUntil: 'networkidle' })
  await site.waitForTimeout(4_000)
  await expect(site.getByRole('dialog')).toHaveCount(0)
  await site.getByRole('link', { name: 'Pricing' }).click()
  const box = site.getByRole('dialog', { name: 'What almost stopped you?' })
  await expect(box).toBeVisible({ timeout: 15_000 })
  await box.getByRole('radio', { name: 'Missing features' }).check()
  await box.getByRole('button', { name: 'Send' }).click()
  await expect(box.getByText('Thank you!')).toBeVisible()
  await site.waitForTimeout(1_000)
  await visitor.close()

  await expect(async () => {
    await owner.goto('/p/kitebox/usage/surveys', { waitUntil: 'networkidle' })
    await expect(owner.getByText('1 answer (100%)').first()).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 60_000, intervals: [2_000, 3_000] })

  // The results, full, meet WCAG A and AA like the other screens.
  const { violations } = await new AxeBuilder({ page: owner })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(violations.map((v) => v.id)).toEqual([])
})
