import { type Browser, test as base, expect, type Page } from '@playwright/test'
import pg from 'pg'

export { expect }

export const PASSWORD = 'correct horse battery'
export const OWNER = { name: 'Ana Owner', email: 'owner@example.com' }

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL must point at the database the panel uses.')
// Ends on its own when idle, so the worker can exit between files.
const pool = new pg.Pool({ connectionString: url, max: 2, allowExitOnIdle: true })

/** Reads or changes the install's database, for what a test can't do in the panel. */
export async function sql<T = Record<string, unknown>>(text: string, values: unknown[] = []) {
  const { rows } = await pool.query(text, values)
  return rows as T[]
}

/** Every page opens in English, whatever the machine's language. */
export const test = base.extend({
  context: async ({ context, baseURL }, use) => {
    await context.addCookies([{ name: 'octadash_locale', value: 'en', url: baseURL ?? '' }])
    await use(context)
  },
})

/** A new browser profile signed in as this person. */
export async function signedIn(browser: Browser, baseURL: string, email: string): Promise<Page> {
  const context = await browser.newContext({ locale: 'en-US' })
  await context.addCookies([{ name: 'octadash_locale', value: 'en', url: baseURL }])
  const page = await context.newPage()
  await page.goto('/sign-in', { waitUntil: 'networkidle' })
  await page.locator('input[name=email]').fill(email)
  await page.locator('input[name=password]').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL((u) => !u.pathname.startsWith('/sign-in'))
  return page
}

/** The id of the pending invitation for this email. */
export async function invitationId(email: string) {
  const [row] = await sql<{ id: string }>(
    `select id from auth_invitation where email = $1 and status = 'pending' order by "createdAt" desc limit 1`,
    [email],
  )
  if (!row) throw new Error(`No pending invitation for ${email}`)
  return row.id
}

/** Accepts an invitation in a new browser profile, creating the account. */
export async function acceptInvitation(
  browser: Browser,
  baseURL: string,
  email: string,
  name: string,
) {
  const id = await invitationId(email)
  const context = await browser.newContext({ locale: 'en-US' })
  await context.addCookies([{ name: 'octadash_locale', value: 'en', url: baseURL }])
  const page = await context.newPage()
  await page.goto(`/invite/${id}`, { waitUntil: 'networkidle' })
  return {
    page,
    id,
    accept: async () => {
      await page.locator('input[name=name]').fill(name)
      await page.locator('input[name=password]').fill(PASSWORD)
      await page.locator('form button[type=submit]').last().click()
      await page.waitForURL(/\/all/, { waitUntil: 'commit' })
      await page.waitForLoadState('networkidle')
    },
  }
}
