'use server'

import { randomBytes, randomUUID } from 'node:crypto'
import { decryptSecret, encryptSecret } from '@octadash/core'
import {
  type ConnectionRule,
  createConnection,
  deleteConnectionData,
  getConnection,
  listConnectionProjects,
  markConnection,
  removeConnectionProject,
  setConnectionProject,
  setProjectArea,
  updateConnection,
} from '@octadash/db'
import { type GatewayProduct, type MoneyConfig, moneyGateway } from '@octadash/integrations'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { isWebhookToken } from '@/lib/money'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireManager } from '@/server/session'
import { getProjectBySlug, listProjects } from '@/server/visible'

/** The product a form names, by slug (its Money page) or by id (the account's page). */
async function productOf(formData: FormData) {
  const { org } = await requireManager()
  const slug = formData.get('slug')
  const id = formData.get('project')
  const { db } = services()
  let project: Awaited<ReturnType<typeof getProjectBySlug>> | undefined
  if (typeof slug === 'string' && slug) project = await getProjectBySlug(db, org.id, slug)
  else if (typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id))
    project = (await listProjects(db, org.id)).find((p) => p.id === id)
  return project ? { org, project } : null
}

/** A payment account of the organization, by id. */
async function moneyAccountOf(orgId: string, id: FormDataEntryValue | null) {
  if (typeof id !== 'string' || !id) return null
  const connection = await getConnection(services().db, orgId, id)
  return connection && moneyGateway(connection.integration) ? connection : null
}

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value.trim() : '')

/** All, Only these products or By metadata, from the form. Null when a list is empty. */
function ruleOf(formData: FormData): ConnectionRule | null {
  const mode = formData.get('mode')
  if (mode === 'all') return { mode: 'all' }
  if (mode === 'customers') return { mode: 'customers', values: [] }
  if (mode === 'products') {
    // Ticked from "Test key", or typed as ids separated by commas.
    const values = [
      ...formData.getAll('product').map(text),
      ...text(formData.get('productIds')).split(','),
    ]
      .map((v) => v.trim())
      .filter(Boolean)
      .slice(0, 200)
    return values.length > 0 ? { mode: 'products', values } : null
  }
  if (mode === 'apps') {
    // Ticked from the account's apps, or typed as app ids separated by commas.
    const values = [...formData.getAll('app').map(text), ...text(formData.get('appIds')).split(',')]
      .map((v) => v.trim())
      .filter(Boolean)
      .slice(0, 100)
    return values.length > 0 ? { mode: 'apps', values: [...new Set(values)] } : null
  }
  if (mode === 'metadata') {
    const values = text(formData.get('tags'))
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
      .slice(0, 50)
    return values.length > 0 ? { mode: 'metadata', values } : null
  }
  return null
}

function sameRule(a: ConnectionRule, b: ConnectionRule) {
  if (a.mode !== b.mode) return false
  if (a.mode === 'all' || b.mode === 'all') return true
  return [...a.values].sort().join('\n') === [...b.values].sort().join('\n')
}

/** Reads the gateway with the key, so a wrong key is told now and not at the first import. */
async function checkKey(gatewayId: string, config: MoneyConfig) {
  const gateway = moneyGateway(gatewayId)
  if (!gateway) return { ok: false, message: 'unknown gateway' }
  try {
    return await gateway.check(config, { fetch, signal: AbortSignal.timeout(15_000) })
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Two products of one account both taking "All of this account" would split
 * nothing: the first would get every payment. The second must pick products
 * or metadata; the "All" one then keeps what the others don't claim.
 */
async function allTakenBy(orgId: string, connectionId: string, projectId: string) {
  const { db } = services()
  const other = (await listConnectionProjects(db, orgId)).find(
    (p) => p.connectionId === connectionId && p.projectId !== projectId && p.rule.mode === 'all',
  )
  if (!other) return null
  const found = await db
    .selectFrom('project')
    .select('name')
    .where('id', '=', other.projectId)
    .executeTakeFirst()
  return found?.name ?? ''
}

/**
 * Reads the connection again from the start (12 months), so stored payments
 * follow the rules as they are now. With `clear`, what was stored goes first:
 * needed when a payment can stop matching any product (a narrower rule, a
 * product leaving), since an unmatched payment is not stored and would keep
 * its old product. The product's numbers fill again in a few minutes.
 */
async function readAgain(orgId: string, connectionId: string, clear: boolean) {
  const { db, clickhouse } = services()
  if (clear) await deleteConnectionData(clickhouse, orgId, connectionId)
  await markConnection(db, connectionId, { status: 'importing', importedAt: null })
}

export interface KeyTest {
  ok: boolean
  message?: string
  products: GatewayProduct[]
  /** The account's apps, for "By app" (RevenueCat); empty when the gateway has none. */
  apps: GatewayProduct[]
}

/** "Test key": reads the gateway and lists its products for "Only these products". */
export async function testMoneyKeyAction(input: {
  gateway: string
  key: string
}): Promise<KeyTest> {
  const t = await getTranslations('moneySetup')
  await requireManager()
  const gateway = moneyGateway(input.gateway)
  const key = input.key.trim()
  if (!gateway || !key) return { ok: false, message: t('errors.noKey'), products: [], apps: [] }
  const result = await checkKey(gateway.id, { key })
  if (!result.ok) return { ok: false, message: result.message, products: [], apps: [] }
  const ctx = { fetch, signal: AbortSignal.timeout(15_000) }
  try {
    const [products, apps] = await Promise.all([
      gateway.hasProducts ? gateway.products({ key }, ctx) : [],
      gateway.apps ? gateway.apps({ key }, ctx) : [],
    ])
    return { ok: true, products: products.slice(0, 200), apps: apps.slice(0, 100) }
  } catch (err) {
    return {
      ok: true,
      message: err instanceof Error ? err.message : String(err),
      products: [],
      apps: [],
    }
  }
}

/**
 * "Connect and import": a new account of the organization. From a product's
 * Money page it serves that product right away, by its rule, and the worker
 * imports 12 months. From Integrations it serves no product yet: its page
 * comes next, where each product gets its rule, and nothing is read before.
 */
export async function connectMoneyAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('moneySetup')
  const { org, user } = await requireManager()
  const forProduct = Boolean(text(formData.get('slug')))
  const found = forProduct ? await productOf(formData) : null
  if (forProduct && !found) return { error: t('errors.notFound') }
  const gateway = moneyGateway(text(formData.get('gateway')))
  if (!gateway) return { error: t('errors.gateway') }
  const key = text(formData.get('key'))
  if (!key) return { error: t('errors.noKey') }
  const token = text(formData.get('token'))
  if (!isWebhookToken(token)) return { error: t('errors.notFound') }
  const webhookSecret = text(formData.get('webhookSecret'))
  const rule = found ? ruleOf(formData) : null
  if (found && !rule) return { error: t('errors.rule') }
  const name = text(formData.get('name')).slice(0, 80) || gateway.name

  const result = await checkKey(gateway.id, { key })
  if (!result.ok) return { error: t('errors.key', { message: result.message ?? '' }) }

  const { db, env } = services()
  const secrets: Record<string, string> = { key: encryptSecret(key, env.OCTADASH_SECRET) }
  if (webhookSecret) secrets.webhookSecret = encryptSecret(webhookSecret, env.OCTADASH_SECRET)
  const connection = await createConnection(db, org.id, randomUUID(), {
    integration: gateway.id,
    name,
    secrets: JSON.stringify(secrets),
    keyHint: key.slice(-4),
    webhookToken: token,
  })
  // Asaas: the key adds the webhook itself, so nothing is left to do by hand.
  const webhook = gateway.createWebhook
    ? await addWebhook(gateway.id, key, {
        token,
        secret: webhookSecret,
        email: user.email,
        name,
      })
    : null
  const query = webhook ? `?${webhookQuery(webhook)}` : ''
  await audit(
    'connect_money',
    { id: connection.id, name, projectId: found?.project.id ?? null },
    { integration: gateway.id, keyHint: key.slice(-4) },
  )
  revalidatePath('/', 'layout')
  if (!found || !rule) redirect(`/settings/integrations/${connection.id}${query}`)
  await setConnectionProject(db, org.id, connection.id, found.project.id, rule)
  await setProjectArea(db, org.id, found.project.id, 'money', 'set_up')
  redirect(`/p/${found.project.slug}/money/setup${query}`)
}

type WebhookResult = { ok: true } | { ok: false; message: string }

/** "webhook=created", or "webhook=failed&why=..." with the gateway's answer, for the next page. */
function webhookQuery(result: WebhookResult) {
  const params = new URLSearchParams({ webhook: result.ok ? 'created' : 'failed' })
  if (!result.ok) params.set('why', result.message.slice(0, 200))
  return params.toString()
}

/** Adds (or updates) the account's webhook in the gateway, with the key itself. */
async function addWebhook(
  gatewayId: string,
  key: string,
  input: { token: string; secret: string; email: string; name: string },
): Promise<WebhookResult> {
  const gateway = moneyGateway(gatewayId)
  if (!gateway?.createWebhook) return { ok: false, message: 'unknown gateway' }
  if (!input.secret) return { ok: false, message: 'no access token' }
  const base = services().env.OCTADASH_URL.replace(/\/$/, '')
  try {
    await gateway.createWebhook(
      { key },
      {
        url: `${base}/hooks/${gateway.id}/${input.token}`,
        token: input.secret,
        email: input.email,
        name: `Octadash · ${input.name}`.slice(0, 100),
      },
      { fetch, signal: AbortSignal.timeout(15_000) },
    )
    return { ok: true }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * "Add the webhook in Asaas": for an account connected before Octadash did
 * it on its own, or when it failed then. A new access token is made and
 * saved, and the gateway's webhook for this URL is added or updated with it.
 */
export async function addMoneyWebhookAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('moneySetup')
  const { org, user } = await requireManager()
  const { db, env } = services()
  const connection = await moneyAccountOf(org.id, formData.get('connection'))
  if (!connection) return { error: t('errors.notFound') }
  const secrets = JSON.parse(connection.secrets) as Record<string, string>
  if (!secrets.key) return { error: t('errors.notFound') }
  const key = decryptSecret(secrets.key, env.OCTADASH_SECRET)
  const secret = randomBytes(24).toString('hex')
  const result = await addWebhook(connection.integration, key, {
    token: connection.webhook_token,
    secret,
    email: user.email,
    name: connection.name,
  })
  if (!result.ok) return { error: t('webhookFailed', { message: result.message }) }
  secrets.webhookSecret = encryptSecret(secret, env.OCTADASH_SECRET)
  await updateConnection(db, org.id, connection.id, { secrets: JSON.stringify(secrets) })
  await audit('add_money_webhook', { id: connection.id, name: connection.name })
  revalidatePath('/', 'layout')
  return { done: true }
}

/**
 * "Use it here too", "Add a product" and "Save" on a product's rule: the
 * product takes its payments from the account by the rule, from its own
 * Money page (by slug) or from the account's page (by id). The account is
 * read again from the start, so payments already stored move to the product
 * they now belong to. A changed rule can leave payments matching nothing, so
 * it clears first.
 */
export async function serveMoneyAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('moneySetup')
  const found = await productOf(formData)
  if (!found) return { error: t('errors.notFound') }
  const { db } = services()
  const connection = await moneyAccountOf(found.org.id, formData.get('connection'))
  if (!connection) return { error: t('errors.notFound') }
  const rule = ruleOf(formData)
  if (!rule) return { error: t('errors.rule') }
  if (rule.mode === 'all') {
    const other = await allTakenBy(found.org.id, connection.id, found.project.id)
    if (other !== null) return { error: t('errors.allTaken', { product: other }) }
  }
  const intent = formData.get('intent')
  const reuse = intent === 'reuse' || intent === 'add'
  const current = (await listConnectionProjects(db, found.org.id)).find(
    (p) => p.connectionId === connection.id && p.projectId === found.project.id,
  )
  if (!reuse && current && sameRule(current.rule, rule)) return { done: true }
  await setConnectionProject(db, found.org.id, connection.id, found.project.id, rule)
  await readAgain(found.org.id, connection.id, !reuse)
  await setProjectArea(db, found.org.id, found.project.id, 'money', 'set_up')
  await audit(
    'use_money_connection',
    { id: connection.id, name: connection.name, projectId: found.project.id },
    { rule },
  )
  revalidatePath('/', 'layout')
  if (intent === 'reuse') redirect(`/p/${found.project.slug}/money/setup`)
  return { done: true }
}

/** "Update keys": a new read-only key or webhook secret; empty fields keep the old one. */
export async function updateMoneyKeysAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('moneySetup')
  const { org } = await requireManager()
  const { db, env } = services()
  const connection = await moneyAccountOf(org.id, formData.get('connection'))
  if (!connection) return { error: t('errors.notFound') }
  const key = text(formData.get('key'))
  const webhookSecret = text(formData.get('webhookSecret'))
  if (!key && !webhookSecret) return { error: t('errors.nothing') }
  if (key) {
    const result = await checkKey(connection.integration, { key })
    if (!result.ok) return { error: t('errors.key', { message: result.message ?? '' }) }
  }
  const secrets = JSON.parse(connection.secrets) as Record<string, string>
  if (key) secrets.key = encryptSecret(key, env.OCTADASH_SECRET)
  if (webhookSecret) secrets.webhookSecret = encryptSecret(webhookSecret, env.OCTADASH_SECRET)
  await updateConnection(db, org.id, connection.id, {
    secrets: JSON.stringify(secrets),
    ...(key ? { keyHint: key.slice(-4) } : {}),
  })
  // A failing connection is read again in the next minute instead of waiting.
  if (key) await markConnection(db, connection.id, { status: 'importing', lastError: null })
  await audit('update_money_keys', { id: connection.id, name: connection.name })
  revalidatePath('/', 'layout')
  return { done: true }
}

/**
 * "Stop using here": the product leaves the account, from its Money page or
 * from the account's page. The account stays in Integrations, for the other
 * products or for a product to use later; "Remove account" there deletes it.
 * What was stored is read again, so the product's payments leave with it.
 */
export async function stopMoneyAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('moneySetup')
  const found = await productOf(formData)
  if (!found) return { error: t('errors.notFound') }
  const { db } = services()
  const connection = await moneyAccountOf(found.org.id, formData.get('connection'))
  if (!connection) return { error: t('errors.notFound') }
  await removeConnectionProject(db, found.org.id, connection.id, found.project.id)
  await readAgain(found.org.id, connection.id, true)
  const all = await listConnectionProjects(db, found.org.id)
  if (!all.some((p) => p.projectId === found.project.id))
    await setProjectArea(db, found.org.id, found.project.id, 'money', null)
  await audit('stop_money_connection', {
    id: connection.id,
    name: connection.name,
    projectId: found.project.id,
  })
  revalidatePath('/', 'layout')
  return { done: true }
}
