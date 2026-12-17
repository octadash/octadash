import { readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { acceptInvitation, expect, invitationId, OWNER, signedIn, sql, test } from './fixtures'

/**
 * Every screen of the panel, opened as people with a limit, the way the
 * review of 2026-12-16 did by hand. A new page is swept without changes here:
 * the list comes from the app's folders.
 *
 * - A member limited to Kitebox, in Uptime and Errors only: Lumen's pages and
 *   the other areas answer "not found", and no page that opens shows Lumen.
 * - A viewer limited to Kitebox (from 02-members): no page shows Lumen, and no
 *   page offers a button that changes something.
 * - Nobody gets an error page.
 */

const APP = join(dirname(fileURLToPath(import.meta.url)), '../../../apps/web/src/app/(app)')

/** Pages with only [slug] in them; ids need data the sweep doesn't make. */
function routes(): string[] {
  const found: string[] = []
  const walk = (dir: string, path: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full, `${path}/${name}`)
      else if (name === 'page.tsx') found.push(path || '/')
    }
  }
  walk(APP, '')
  return found
    .filter((r) => !/\[(?!slug\])[^\]]+\]/.test(r))
    .flatMap((r) =>
      r.includes('[slug]') ? ['kitebox', 'lumen'].map((s) => r.replace('[slug]', s)) : [r],
    )
    .sort()
}

/** The area a page belongs to, as the limit names them (null: open to all). */
function areaOf(route: string): string | null {
  const parts = route.split('/').filter(Boolean)
  const area = parts[0] === 'all' ? parts[1] : parts[0] === 'p' ? parts[2] : undefined
  const areas = ['uptime', 'security', 'seo', 'traffic', 'usage', 'errors', 'money', 'costs']
  if (area === 'logs' || area === 'result' || (area && areas.includes(area))) return area
  return null
}

/** Buttons a viewer must never see: each one changes something. */
const CHANGES =
  /^(new|add|create|delete|remove|edit|save|take|resolve|invite|connect|rename|mute|accept|turn (on|off)|open an incident|rotate|restore|import|upload|archive|assign|stop)\b/i

/** A person's own settings: everyone changes their own profile and notifications. */
const OWN = ['/settings/profile', '/settings/notifications']

async function open(page: Page, route: string) {
  const res = await page.request.get(route, { maxRedirects: 0 })
  const body = res.status() === 200 ? await res.text() : ''
  return { status: res.status(), body, location: res.headers().location ?? '' }
}

const errorPage = (body: string) => /__next_error__|"digest":"/.test(body)

test.describe.configure({ mode: 'serial' })

test('a member limited to one product and two areas opens only those', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000)
  const [org] = await sql<{ id: string }>('select id from auth_organization limit 1')
  const [kitebox] = await sql<{ id: string }>(`select id from project where slug = 'kitebox'`)
  let [member] = await sql<{ id: string }>(
    `select id from auth_user where email = 'member@example.com'`,
  )
  if (!member) {
    const owner = await signedIn(browser, baseURL ?? '', OWNER.email)
    await owner.goto('/settings/members', { waitUntil: 'networkidle' })
    await owner.getByRole('button', { name: /^Invite/ }).click()
    const dialog = owner.getByRole('dialog')
    await dialog.locator('input[name=email]').fill('member@example.com')
    await dialog.locator('select[name=role]').selectOption('member')
    await dialog.getByRole('button', { name: 'Send invitation' }).click()
    await expect.poll(() => invitationId('member@example.com').catch(() => null)).toBeTruthy()
    const invite = await acceptInvitation(
      browser,
      baseURL ?? '',
      'member@example.com',
      'Max Member',
    )
    await invite.accept()
    ;[member] = await sql<{ id: string }>(
      `select id from auth_user where email = 'member@example.com'`,
    )
  }
  await sql(
    `insert into member_access (org_id, user_id, project_ids, group_ids, all_products, areas)
     values ($1, $2, $3, '{}', false, '{uptime,errors}')
     on conflict (org_id, user_id) do update
       set project_ids = excluded.project_ids, all_products = false, areas = excluded.areas`,
    [org?.id, member?.id, [kitebox?.id]],
  )

  const page = await signedIn(browser, baseURL ?? '', 'member@example.com')
  const wrong: string[] = []
  for (const route of routes()) {
    const { status, body } = await open(page, route)
    const area = areaOf(route)
    const hidden =
      route.includes('/lumen') || (area !== null && !['uptime', 'errors'].includes(area))
    if (status >= 500 || errorPage(body)) wrong.push(`${route}: error page (${status})`)
    else if (hidden && status === 200) wrong.push(`${route}: opens, should be not found`)
    else if (body.includes('Lumen')) wrong.push(`${route}: shows Lumen`)
  }
  expect(wrong).toEqual([])
})

test('a viewer limited to one product sees no other product and no button that changes something', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000)
  const page = await signedIn(browser, baseURL ?? '', 'viewer@example.com')
  const wrong: string[] = []
  for (const route of routes()) {
    const { status, body } = await open(page, route)
    if (status >= 500 || errorPage(body)) {
      wrong.push(`${route}: error page (${status})`)
      continue
    }
    if (status !== 200) continue
    if (body.includes('Lumen')) wrong.push(`${route}: shows Lumen`)
    if (OWN.includes(route)) continue
    await page.goto(route, { waitUntil: 'networkidle' })
    const names = await page
      .locator('main button:visible, main [role=button]:visible, main a:visible')
      .evaluateAll((els) =>
        els.map((e) =>
          (e.getAttribute('aria-label') || e.textContent || '').trim().replace(/\s+/g, ' '),
        ),
      )
    for (const name of new Set(names.filter((n) => CHANGES.test(n)))) {
      wrong.push(`${route}: "${name}"`)
    }
  }
  expect(wrong).toEqual([])
})
