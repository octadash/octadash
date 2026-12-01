import { randomBytes, randomUUID } from 'node:crypto'
import { decryptSecret, encryptSecret } from '@octadash/core'
import {
  createConnection,
  getConnection,
  getOrganizationSettings,
  listConnectionApps,
  listConnections,
  listProductApps,
  markConnection,
  type PlayBreakdownRow,
  type PlayDay,
  type PlayIssue,
  type PlayReview,
  type PlayVersion,
  playBreakdown,
  playDays,
  playIssues,
  playReviews,
  playVersions,
  type StoreAppRow,
  saveStoreApps,
  setConnectionNotice,
  updateConnection,
} from '@octadash/db'
import {
  accountApps,
  bucketOf,
  googlePlay,
  type PlayApp,
  type PlayConfig,
  type PlayFile,
  packagesOf,
  serviceAccountOf,
} from '@octadash/integrations'
import { type PeriodChoice, type Range, resolveChoice } from '@/lib/period'
import { services } from './context'

/**
 * Google Play: the service account of the organization (its JSON key file,
 * pasted only in the panel, encrypted at once and never sent back), the
 * reports bucket, the apps and the product each belongs to, and what a
 * product's Android apps did in the store.
 */

export type PlayError = 'file' | 'bucket' | 'key' | 'notFound'

export type PlayResult<T = object> =
  | ({ ok: true } & T)
  | { ok: false; error: PlayError; message?: string }

/** What each failure means, for a person or an AI app. */
export const PLAY_ERRORS: Record<PlayError, string> = {
  file: 'The JSON file is missing or is not a service account key (Google Cloud › IAM › Service accounts › Keys › JSON).',
  bucket:
    'The Cloud Storage URI is missing or is not a Play reports bucket: it starts with gs://pubsite_prod_ (Play Console › Download reports › Statistics › Copy Cloud Storage URI).',
  key: 'Google refused the service account key: make a new JSON key for it and try again.',
  notFound: 'No such account or app.',
}

const ctx = () => ({ fetch, signal: AbortSignal.timeout(25_000) })

/** A Google Play account of the organization, or null. */
export async function playConnection(orgId: string, id: string) {
  const connection = await getConnection(services().db, orgId, id)
  return connection && connection.integration === googlePlay.id ? connection : null
}

/** Every Google Play account of the organization. */
export async function playConnections(orgId: string) {
  return (await listConnections(services().db, orgId)).filter(
    (c) => c.integration === googlePlay.id,
  )
}

export function playConfigOf(row: { secrets: string }): PlayConfig {
  const stored = JSON.parse(row.secrets) as Record<string, string>
  const secret = services().env.OCTADASH_SECRET
  const open = (key: string) => {
    try {
      return stored[key] ? decryptSecret(stored[key], secret) : ''
    } catch {
      return ''
    }
  }
  let packages: string[] = []
  try {
    const parsed = JSON.parse(open('packages') || '[]') as unknown
    if (Array.isArray(parsed)) packages = parsed.filter((p): p is string => typeof p === 'string')
  } catch {
    packages = []
  }
  return { serviceAccount: open('serviceAccount'), bucket: open('bucket'), packages }
}

/** What the account page shows: none of it is secret (Google shows the email and bucket to the account's admins). */
export function playDetails(row: { secrets: string; key_hint: string }) {
  const config = playConfigOf(row)
  const account = serviceAccountOf(config.serviceAccount)
  return {
    email: account?.clientEmail ?? row.key_hint,
    project: account?.projectId ?? '',
    bucket: config.bucket,
    packages: config.packages,
  }
}

const sealed = (config: PlayConfig) => {
  const secret = services().env.OCTADASH_SECRET
  return JSON.stringify({
    serviceAccount: encryptSecret(config.serviceAccount, secret),
    bucket: encryptSecret(config.bucket, secret),
    packages: encryptSecret(JSON.stringify(config.packages), secret),
  })
}

interface Checked {
  config: PlayConfig
  /** Why the bucket cannot be read yet (Google can take a day to let a new account in). */
  bucketError?: string
  /** Why the vitals cannot be read (the Reporting API off), when so. */
  vitalsError?: string
}

async function checked(input: {
  serviceAccount: string
  bucket: string
  packages: string
}): Promise<PlayResult<Checked>> {
  const serviceAccount = input.serviceAccount.trim()
  if (!serviceAccountOf(serviceAccount)) return { ok: false, error: 'file' }
  const bucket = bucketOf(input.bucket)
  if (!bucket) return { ok: false, error: 'bucket' }
  const config: PlayConfig = { serviceAccount, bucket, packages: packagesOf(input.packages) }
  const result = await googlePlay.check(config, ctx())
  if (!result.signedIn) return { ok: false, error: 'key', message: result.message }
  return {
    ok: true,
    config,
    ...(result.ok ? {} : { bucketError: result.message }),
    ...(result.vitals ? { vitalsError: result.vitals } : {}),
  }
}

/** Lists the apps now (Reporting API, bucket files, typed names) and saves them; never throws. */
async function listApps(orgId: string, connectionId: string, config: PlayConfig) {
  const { db } = services()
  let listed: PlayApp[] | null = null
  let files: PlayFile[] = []
  try {
    listed = await googlePlay.apps(config, ctx())
    await setConnectionNotice(db, connectionId, null)
  } catch (err) {
    listed = null
    await setConnectionNotice(db, connectionId, (err as Error).message)
  }
  let bucketError: string | null = null
  try {
    files = await googlePlay.files(config, ctx())
  } catch (err) {
    bucketError = (err as Error).message.slice(0, 500)
  }
  const known = await listConnectionApps(db, connectionId)
  const apps = accountApps(listed, files, config.packages, known)
  // Without the API and the bucket, only the typed names are sure: keep the rest as they were.
  await saveStoreApps(
    db,
    orgId,
    connectionId,
    listed === null && bucketError
      ? [...apps, ...known.filter((a) => !a.goneAt && !apps.some((x) => x.id === a.id))]
      : apps,
    new Date(),
  )
  await markConnection(
    db,
    connectionId,
    bucketError
      ? { status: 'failing', lastError: bucketError }
      : { status: 'ok', lastError: null, syncedAt: new Date() },
  )
  return apps.length
}

/**
 * "Connect Google Play": checks that the service account signs in, keeps it
 * encrypted with the bucket and the typed packages, and lists the apps. A
 * bucket that refuses is saved anyway and says why: Google can take up to a
 * day to let a new service account in, and the worker tries every few hours.
 */
export async function connectPlay(
  orgId: string,
  input: { serviceAccount: string; bucket: string; packages: string; name?: string },
): Promise<PlayResult<{ id: string; apps: number; bucketError?: string; vitalsError?: string }>> {
  const check = await checked(input)
  if (!check.ok) return check
  const { db } = services()
  const account = serviceAccountOf(check.config.serviceAccount)
  const connection = await createConnection(db, orgId, randomUUID(), {
    integration: googlePlay.id,
    name: input.name?.trim().slice(0, 80) || googlePlay.name,
    secrets: sealed(check.config),
    keyHint: (account?.clientEmail ?? '').slice(0, 200),
    webhookToken: randomBytes(16).toString('hex'),
  })
  const apps = await listApps(orgId, connection.id, check.config)
  return {
    ok: true,
    id: connection.id,
    apps,
    ...(check.bucketError ? { bucketError: check.bucketError } : {}),
    ...(check.vitalsError ? { vitalsError: check.vitalsError } : {}),
  }
}

/**
 * "Change": a new JSON key file, bucket or package names. Without a new file
 * the service account stays; it is checked with Google before saving.
 */
export async function updatePlay(
  orgId: string,
  id: string,
  input: { serviceAccount?: string; bucket: string; packages: string },
): Promise<PlayResult<{ bucketError?: string; vitalsError?: string }>> {
  const connection = await playConnection(orgId, id)
  if (!connection) return { ok: false, error: 'notFound' }
  const current = playConfigOf(connection)
  const check = await checked({
    serviceAccount: input.serviceAccount?.trim() || current.serviceAccount,
    bucket: input.bucket || current.bucket,
    packages: input.packages,
  })
  if (!check.ok) return check
  const { db } = services()
  const account = serviceAccountOf(check.config.serviceAccount)
  await updateConnection(db, orgId, id, {
    secrets: sealed(check.config),
    keyHint: (account?.clientEmail ?? '').slice(0, 200),
  })
  await listApps(orgId, id, check.config)
  return {
    ok: true,
    ...(check.bucketError ? { bucketError: check.bucketError } : {}),
    ...(check.vitalsError ? { vitalsError: check.vitalsError } : {}),
  }
}

export interface PlayTotals {
  visitors: number
  acquisitions: number
  installs: number
  uninstalls: number
  crashes: number
  anrs: number
  reviews: number
  stars: number
}

export function addPlayDays(days: PlayDay[]): PlayTotals {
  const total: PlayTotals = {
    visitors: 0,
    acquisitions: 0,
    installs: 0,
    uninstalls: 0,
    crashes: 0,
    anrs: 0,
    reviews: 0,
    stars: 0,
  }
  for (const d of days)
    for (const key of Object.keys(total) as (keyof PlayTotals)[]) total[key] += d[key]
  return total
}

/** A share of the period's vitals users, weighted by each day's users (0 to 1); null without vitals. */
export function vitalsRate(days: PlayDay[], key: 'crashRate' | 'anrRate'): number | null {
  let users = 0
  let weighted = 0
  for (const d of days) {
    const value = d[key]
    if (value === null || d.vitalsUsers <= 0) continue
    users += d.vitalsUsers
    weighted += value * d.vitalsUsers
  }
  return users > 0 ? weighted / users : null
}

/** The last day of the period with this number, and its value (devices with the app, the rating so far). */
export function lastOf(days: PlayDay[], pick: (d: PlayDay) => number | null) {
  for (let i = days.length - 1; i >= 0; i--) {
    const day = days[i] as PlayDay
    const value = pick(day)
    if (value !== null && value > 0) return { day: day.day, value }
  }
  return null
}

export interface PlayData {
  timeZone: string
  period: Range
  apps: StoreAppRow[]
  days: PlayDay[]
  previousDays: PlayDay[]
  totals: PlayTotals
  previous: PlayTotals
  /** Store listing visitors and acquisitions by country (ISO code) and by traffic source. */
  countries: PlayBreakdownRow[]
  sources: PlayBreakdownRow[]
  versions: PlayVersion[]
  reviews: PlayReview[]
  issues: PlayIssue[]
}

/** A product's Google Play page, or the MCP's answer. */
export async function loadPlay(
  orgId: string,
  projectIds: string[],
  choice: PeriodChoice,
  now = new Date(),
): Promise<PlayData> {
  const { db, clickhouse } = services()
  const settings = await getOrganizationSettings(db, orgId)
  const period = resolveChoice(choice, now, settings.timeZone)
  const playIds = new Set((await playConnections(orgId)).map((c) => c.id))
  const apps = (await listProductApps(db, orgId, projectIds)).filter(
    (a) => a.projectId && playIds.has(a.connectionId),
  )
  const appIds = apps.map((a) => a.id)
  const scope = { orgId, appIds, from: period.days.from, to: period.days.to }
  const before = { ...scope, from: period.previousDays.from, to: period.previousDays.to }
  const [days, previousDays, countries, sources, versions, reviews, issues] = await Promise.all([
    playDays(clickhouse, scope),
    playDays(clickhouse, before),
    playBreakdown(clickhouse, scope, 'country'),
    playBreakdown(clickhouse, scope, 'source'),
    playVersions(clickhouse, scope),
    playReviews(clickhouse, scope),
    playIssues(clickhouse, scope),
  ])
  return {
    timeZone: settings.timeZone,
    period,
    apps,
    days,
    previousDays,
    totals: addPlayDays(days),
    previous: addPlayDays(previousDays),
    countries,
    sources,
    versions,
    reviews,
    issues,
  }
}
