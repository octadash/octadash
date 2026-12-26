import { randomBytes, randomUUID } from 'node:crypto'
import { decryptSecret, encryptSecret } from '@octadash/core'
import {
  addStoreVendor,
  createConnection,
  deleteConnection,
  deleteConnectionData,
  deleteStoreRows,
  getConnection,
  getOrganizationSettings,
  listConnectionApps,
  listConnections,
  listProductApps,
  listProjects,
  listStoreVendors,
  markConnection,
  markStoreRequests,
  removeStoreVendor,
  type StoreAppRow,
  type StoreBreakdownRow,
  type StoreDay,
  type StoreReportPick,
  saveStoreApps,
  setStoreAppProduct,
  storeBreakdown,
  storeDays,
  storeReportNames,
  updateConnection,
} from '@octadash/db'
import {
  ensureRequests,
  isStoreIntegration,
  isVendorNumber,
  readsAsKey,
  type StoreConfig,
  type StorePlatform,
  storePlatform,
} from '@octadash/integrations'
import { type PeriodChoice, type Range, resolveChoice } from '@/lib/period'
import { services } from './context'

/**
 * App stores (App Store Connect): the account of the organization, its apps
 * and the product each belongs to, and what a product's apps did in the
 * store. The key (.p8) is pasted only in the panel, encrypted at once and
 * never sent back to the browser or an AI app.
 */

export type StoreError =
  | 'platform'
  | 'issuer'
  | 'keyId'
  | 'file'
  | 'key'
  | 'notFound'
  | 'product'
  | 'request'
  | 'vendor'
  | 'vendorRefused'

export type StoreResult<T = object> =
  ({ ok: true } & T) | { ok: false; error: StoreError; message?: string }

/** What each failure means, for a person or an AI app. */
export const STORE_ERRORS: Record<StoreError, string> = {
  platform: 'Only App Store Connect can be connected for now.',
  issuer: 'The Issuer ID is missing or does not look like one (a UUID).',
  keyId: 'The Key ID is missing or does not look like one (10 letters and digits).',
  file: 'The .p8 file is missing or is not a private key.',
  key: 'Apple refused the key: check the Issuer ID, the Key ID and the .p8 file.',
  notFound: 'No such account or app.',
  product: 'No such product.',
  request:
    'Apple refused to start the reports. The key must be a Team key with the Admin role; the product is saved and Octadash tries again every few hours.',
  vendor:
    'A vendor number has only digits, such as 80000001. It is in App Store Connect, Payments and Financial Reports, at the top left.',
  vendorRefused:
    'Apple refused the vendor number: check it in App Store Connect, Payments and Financial Reports, and that the key has the Admin, Finance or Sales role.',
}

const ISSUER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KEY_ID = /^[A-Z0-9]{8,12}$/i

const ctx = () => ({ fetch, signal: AbortSignal.timeout(20_000) })

/** A store account of the organization, or null. */
export async function storeConnection(orgId: string, id: string) {
  const connection = await getConnection(services().db, orgId, id)
  return connection && storePlatform(connection.integration) ? connection : null
}

export function storeConfigOf(row: { secrets: string }): StoreConfig {
  const stored = JSON.parse(row.secrets) as Record<string, string>
  const secret = services().env.OCTADASH_SECRET
  const open = (key: string) => {
    try {
      return stored[key] ? decryptSecret(stored[key], secret) : ''
    } catch {
      return ''
    }
  }
  return { issuerId: open('issuerId'), keyId: open('keyId'), privateKey: open('privateKey') }
}

/** The Issuer ID of an account, for its page (it is not secret: Apple shows it to every Admin). */
export function storeIssuer(row: { secrets: string }): string {
  return storeConfigOf(row).issuerId
}

async function checked(
  platform: StorePlatform,
  input: { issuerId: string; keyId: string; privateKey: string },
): Promise<StoreResult<{ config: StoreConfig }>> {
  const config = {
    issuerId: input.issuerId.trim(),
    keyId: input.keyId.trim().toUpperCase(),
    privateKey: input.privateKey.trim(),
  }
  if (!ISSUER.test(config.issuerId)) return { ok: false, error: 'issuer' }
  if (!KEY_ID.test(config.keyId)) return { ok: false, error: 'keyId' }
  if (!config.privateKey || !readsAsKey(config.privateKey)) return { ok: false, error: 'file' }
  const result = await platform.check(config, ctx())
  if (!result.ok) return { ok: false, error: 'key', message: result.message }
  return { ok: true, config }
}

const sealed = (config: StoreConfig) => {
  const secret = services().env.OCTADASH_SECRET
  return JSON.stringify({
    issuerId: encryptSecret(config.issuerId, secret),
    keyId: encryptSecret(config.keyId, secret),
    privateKey: encryptSecret(config.privateKey, secret),
  })
}

/**
 * "Connect App Store Connect": checks the key with Apple, keeps it encrypted
 * and lists the apps right away, so each can be given its product.
 */
export async function connectStore(
  orgId: string,
  input: { platform?: string; issuerId: string; keyId: string; privateKey: string; name?: string },
): Promise<StoreResult<{ id: string; apps: number }>> {
  const platform = storePlatform(input.platform || 'app-store-connect')
  if (!platform) return { ok: false, error: 'platform' }
  const check = await checked(platform, input)
  if (!check.ok) return check
  const { db } = services()
  const connection = await createConnection(db, orgId, randomUUID(), {
    integration: platform.id,
    name: input.name?.trim().slice(0, 80) || platform.name,
    secrets: sealed(check.config),
    keyHint: check.config.keyId,
    webhookToken: randomBytes(16).toString('hex'),
  })
  let apps = 0
  try {
    const list = await platform.apps(check.config, ctx())
    await saveStoreApps(db, orgId, connection.id, list, new Date())
    apps = list.length
    await markConnection(db, connection.id, { status: 'ok', lastError: null, syncedAt: new Date() })
  } catch (err) {
    await markConnection(db, connection.id, {
      status: 'failing',
      lastError: (err as Error).message.slice(0, 500),
    })
  }
  return { ok: true, id: connection.id, apps }
}

/** "Change key": a new key for the same account, checked first. */
export async function updateStoreKey(
  orgId: string,
  id: string,
  input: { issuerId: string; keyId: string; privateKey: string },
): Promise<StoreResult> {
  const connection = await storeConnection(orgId, id)
  const platform = connection ? storePlatform(connection.integration) : undefined
  if (!connection || !platform) return { ok: false, error: 'notFound' }
  const check = await checked(platform, input)
  if (!check.ok) return check
  const { db } = services()
  await updateConnection(db, orgId, id, {
    secrets: sealed(check.config),
    keyHint: check.config.keyId,
  })
  await markConnection(db, id, { status: 'ok', lastError: null })
  return { ok: true }
}

/** A product by id, slug or name; null for none; undefined when no product matches. */
async function productOf(orgId: string, product: string | null) {
  if (!product) return null
  const wanted = product.trim().toLowerCase()
  const found = (await listProjects(services().db, orgId)).find(
    (p) => p.id === product || p.slug === wanted || p.name.toLowerCase() === wanted,
  )
  return found ?? undefined
}

/**
 * "This app is <product>'s". With a product, Apple is asked right away to
 * start the reports (the past once, then every day), so a key that cannot
 * (not Admin) says so now; the worker keeps trying every few hours anyway.
 * A Google Play app is read at the next read: its files are already there.
 * Null product: no one's, and Octadash stops reading it (what came is kept).
 */
export async function setAppsProduct(
  orgId: string,
  connectionId: string,
  appIds: string[],
  product: string | null,
): Promise<StoreResult<{ changed: number; requested: number; requestError?: string }>> {
  const { db } = services()
  const connection = await getConnection(db, orgId, connectionId)
  if (!connection || !isStoreIntegration(connection.integration))
    return { ok: false, error: 'notFound' }
  // Google Play has nothing to ask for: its reports are already in the bucket.
  const platform = storePlatform(connection.integration)
  const found = await productOf(orgId, product)
  if (found === undefined) return { ok: false, error: 'product' }
  const apps = await listConnectionApps(db, connectionId)
  const ids = appIds.filter((id) => apps.some((a) => a.id === id && !a.goneAt))
  if (ids.length === 0) return { ok: false, error: 'notFound' }
  const changed = await setStoreAppProduct(db, orgId, connectionId, ids, found?.id ?? null)
  let requested = 0
  let requestError: string | undefined
  if (found && platform) {
    const config = storeConfigOf(connection)
    for (const id of ids) {
      const app = apps.find((a) => a.id === id)
      if (app?.ongoingRequest) continue
      try {
        const asked = await ensureRequests(platform, config, ctx(), id)
        await markStoreRequests(db, connectionId, id, {
          ongoing: asked.ongoing?.id ?? null,
          snapshot: asked.snapshot?.id ?? null,
          ...(asked.ongoing || asked.snapshot ? { requestedAt: new Date() } : {}),
          error: asked.error,
        })
        if (asked.ongoing) requested++
        if (asked.error) requestError = asked.error
      } catch (err) {
        requestError = (err as Error).message
        await markStoreRequests(db, connectionId, id, { error: requestError })
      }
    }
  }
  return { ok: true, changed, requested, ...(requestError ? { requestError } : {}) }
}

/**
 * "Remove": the account (App Store Connect or Google Play), its apps and
 * every row read from it. The report requests stay at Apple (an Admin can
 * delete them there), the service account stays in Play Console; nothing
 * else changes.
 */
export async function removeStore(orgId: string, id: string): Promise<StoreResult> {
  const { db, clickhouse } = services()
  const connection = await getConnection(db, orgId, id)
  if (!connection || !isStoreIntegration(connection.integration))
    return { ok: false, error: 'notFound' }
  await deleteConnection(db, orgId, id)
  await deleteStoreRows(clickhouse, orgId, id)
  // The sales it brought to Money.
  await deleteConnectionData(clickhouse, orgId, id)
  return { ok: true }
}

/**
 * "Add vendor number": Octadash reads the sales reports of this number too,
 * checked first by asking Apple for a day. An account has one per legal
 * entity that sells, so it can have several. The worker reads the past year
 * in the next minutes and the sales appear in Money.
 */
export async function addVendorNumber(
  orgId: string,
  id: string,
  value: string,
): Promise<StoreResult<{ number: string }>> {
  const connection = await storeConnection(orgId, id)
  const platform = connection ? storePlatform(connection.integration) : undefined
  if (!connection || !platform) return { ok: false, error: 'notFound' }
  const number = value.replace(/[\s#]/g, '')
  if (!isVendorNumber(number)) return { ok: false, error: 'vendor' }
  const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)
  try {
    await platform.salesDay(storeConfigOf(connection), ctx(), number, day)
  } catch (err) {
    return { ok: false, error: 'vendorRefused', message: (err as Error).message.slice(0, 300) }
  }
  await addStoreVendor(services().db, id, number)
  return { ok: true, number }
}

/** Stops reading a vendor number: its sales leave Money in the next minutes. */
export async function removeVendorNumber(
  orgId: string,
  id: string,
  number: string,
): Promise<StoreResult> {
  const { db } = services()
  const connection = await storeConnection(orgId, id)
  const known = connection ? await listStoreVendors(db, id) : []
  if (!known.some((v) => v.number === number)) return { ok: false, error: 'notFound' }
  await removeStoreVendor(db, id, number)
  return { ok: true }
}

/** Every store account of the organization. */
export async function storeConnections(orgId: string) {
  return (await listConnections(services().db, orgId)).filter((c) => storePlatform(c.integration))
}

/** What an app is waiting for, in one word, for the panel and the MCP. */
export type AppState = 'noProduct' | 'failing' | 'waiting' | 'reading' | 'gone'

/**
 * App Store: failing when Apple refused the reports. Google Play: failing
 * when nothing could be read yet and something said why (vitals off, a file
 * refused); with data, an error is shown beside "reading".
 */
export function appState(app: StoreAppRow): AppState {
  if (app.goneAt) return 'gone'
  if (!app.projectId) return 'noProduct'
  if (app.dataThrough) return 'reading'
  if (app.requestError && !app.ongoingRequest) return 'failing'
  return 'waiting'
}

/**
 * The report each number comes from: the Standard one (Apple's advice), the
 * Detailed one when only it exists. Names are matched loosely, so a small
 * rename at Apple does not blank the page.
 */
export function pickReports(names: string[]): StoreReportPick {
  const find = (pattern: RegExp) => {
    const hits = names.filter((n) => pattern.test(n))
    return (
      hits.find((n) => /standard$/i.test(n)) ??
      hits.find((n) => !/detailed$/i.test(n)) ??
      hits[0] ??
      ''
    )
  }
  return {
    engagement: find(/discovery and engagement/i),
    downloads: find(/^app (store )?downloads?\b/i),
    sessions: find(/^app sessions\b(?! context)/i),
    installs: find(/installations and deletions/i),
    crashes: find(/^app crashes\b(?! expanded)/i),
  }
}

export interface StoreTotals {
  impressions: number
  pageViews: number
  firstDownloads: number
  redownloads: number
  sessions: number
  sessionSeconds: number
  activeDevices: number
  crashes: number
  installs: number
  deletions: number
}

export function addDays(days: StoreDay[]): StoreTotals {
  const total: StoreTotals = {
    impressions: 0,
    pageViews: 0,
    firstDownloads: 0,
    redownloads: 0,
    sessions: 0,
    sessionSeconds: 0,
    activeDevices: 0,
    crashes: 0,
    installs: 0,
    deletions: 0,
  }
  for (const d of days)
    for (const key of Object.keys(total) as (keyof StoreTotals)[]) total[key] += d[key]
  return total
}

/** A share in percent with one decimal; null when there is nothing to divide by. */
export const rate = (part: number, whole: number) =>
  whole > 0 ? Math.round((part / whole) * 1000) / 10 : null

export interface StoreData {
  timeZone: string
  period: Range
  apps: StoreAppRow[]
  pick: StoreReportPick
  days: StoreDay[]
  previousDays: StoreDay[]
  totals: StoreTotals
  previous: StoreTotals
  /** First-time downloads and redownloads by country (ISO code as Apple writes it). */
  countries: StoreBreakdownRow[]
  /** The same, by where people found the app (App Store search, browse, web or app referrer). */
  sources: StoreBreakdownRow[]
  /** Sessions, devices that opened the app, and crashes, by app version. */
  versions: { version: string; sessions: number; devices: number; crashes: number }[]
}

/** A product's App Store page, or the MCP's answer: the funnel by day, places, sources and versions. */
export async function loadStore(
  orgId: string,
  projectIds: string[],
  choice: PeriodChoice,
  now = new Date(),
): Promise<StoreData> {
  const { db, clickhouse } = services()
  const settings = await getOrganizationSettings(db, orgId)
  const period = resolveChoice(choice, now, settings.timeZone)
  const apple = new Set((await storeConnections(orgId)).map((c) => c.id))
  const apps = (await listProductApps(db, orgId, projectIds)).filter(
    (a) => a.projectId && apple.has(a.connectionId),
  )
  const appIds = apps.map((a) => a.id)
  const pick = pickReports(await storeReportNames(clickhouse, orgId, appIds))
  const scope = { orgId, appIds, from: period.days.from, to: period.days.to }
  const before = { ...scope, from: period.previousDays.from, to: period.previousDays.to }
  const DOWNLOADS = { column: 'Download Type', values: ['First-time download', 'Redownload'] }
  const [days, previousDays, countries, sources, sessionsBy, crashesBy] = await Promise.all([
    storeDays(clickhouse, scope, pick),
    storeDays(clickhouse, before, pick),
    storeBreakdown(clickhouse, scope, {
      report: pick.downloads,
      by: 'Territory',
      metrics: ['Counts'],
      only: DOWNLOADS,
    }),
    storeBreakdown(clickhouse, scope, {
      report: pick.downloads,
      by: 'Source Type',
      metrics: ['Counts'],
      only: DOWNLOADS,
    }),
    storeBreakdown(clickhouse, scope, {
      report: pick.sessions,
      by: 'App Version',
      metrics: ['Sessions', 'Unique Devices'],
      limit: 30,
    }),
    storeBreakdown(clickhouse, scope, {
      report: pick.crashes,
      by: 'App Version',
      metrics: ['Crashes'],
      limit: 30,
    }),
  ])
  const versions = new Map<string, { sessions: number; devices: number; crashes: number }>()
  for (const r of sessionsBy)
    versions.set(r.value, { sessions: r.totals[0] ?? 0, devices: r.totals[1] ?? 0, crashes: 0 })
  for (const r of crashesBy) {
    const known = versions.get(r.value) ?? { sessions: 0, devices: 0, crashes: 0 }
    known.crashes = r.totals[0] ?? 0
    versions.set(r.value, known)
  }
  return {
    timeZone: settings.timeZone,
    period,
    apps,
    pick,
    days,
    previousDays,
    totals: addDays(days),
    previous: addDays(previousDays),
    countries,
    sources,
    versions: [...versions.entries()]
      .map(([version, v]) => ({ version, ...v }))
      .sort(
        (a, b) =>
          b.version.localeCompare(a.version, undefined, { numeric: true }) ||
          b.sessions - a.sessions,
      ),
  }
}
