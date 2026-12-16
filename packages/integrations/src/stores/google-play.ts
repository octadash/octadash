import { createHash, createPrivateKey, sign } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import type { IntegrationContext, LocalizedText, SetupGuide, TestResult } from '../types'
import { parseTable } from './app-store-connect'
import { StoreApiError, type StoreRow } from './types'

/**
 * Google Play: the monthly report files Play Console writes to the
 * developer's Cloud Storage bucket (store listing visitors and acquisitions,
 * installs, crashes, ratings, reviews), and Android vitals from the Play
 * Developer Reporting API (crash and ANR rates by version, the top issues).
 * Octadash signs in as a service account (OAuth2 server to server: a JWT
 * signed with the key of its JSON file) and only reads.
 * https://support.google.com/googleplay/android-developer/answer/6135870
 * https://developers.google.com/play/developer/reporting
 */

export interface PlayConfig {
  /** The service account's JSON key file, as text. */
  serviceAccount: string
  /** The reports bucket: "pubsite_prod_rev_01234567890987654321". */
  bucket: string
  /** Package names typed in the panel, read even before Google lists them. */
  packages: string[]
}

export interface ServiceAccount {
  clientEmail: string
  privateKey: string
  keyId: string
  projectId: string
}

/** One file of the bucket that Octadash reads. */
export interface PlayFile {
  /** "stats/installs/installs_com.example.app_202611_overview.csv" */
  name: string
  /** Cloud Storage's generation: a new one each time Google rewrites the file. */
  generation: string
  /** "2026-11-30": when Google last wrote it. */
  updated: string
  size: number
  /** md5 of the file, base64, as Cloud Storage gives it. */
  md5: string
  /**
   * "gzip" when Google stored the file compressed: size and md5 are then of
   * the compressed bytes, and Cloud Storage may hand the file back already
   * decompressed. '' otherwise.
   */
  contentEncoding?: string
  /** installs, crashes, ratings, store_performance, reviews. */
  kind: PlayKind
  packageName: string
  /** "202611" */
  month: string
  /** overview, country, app_version...; '' for reviews. */
  dimension: string
  /** The report its rows are kept under: "installs_overview", "reviews". */
  report: string
}

export type PlayKind = 'installs' | 'crashes' | 'ratings' | 'store_performance' | 'reviews'

/** An Android app the service account sees in Play Console. */
export interface PlayApp {
  packageName: string
  displayName: string
}

/** Android vitals metric sets read, and their metrics. */
export const VITALS = {
  crashRateMetricSet: {
    report: 'vitals_crash_rate',
    metrics: ['crashRate', 'userPerceivedCrashRate', 'distinctUsers'],
  },
  anrRateMetricSet: {
    report: 'vitals_anr_rate',
    metrics: ['anrRate', 'userPerceivedAnrRate', 'distinctUsers'],
  },
} as const

export type VitalsSet = keyof typeof VITALS

/** The report of the top issues (crashes and ANRs grouped by cause), one snapshot a day. */
export const ISSUES_REPORT = 'vitals_issues'

const STORAGE = 'https://storage.googleapis.com/storage/v1'
const REPORTING = 'https://playdeveloperreporting.googleapis.com/v1beta1'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SCOPES = {
  storage: 'https://www.googleapis.com/auth/devstorage.read_only',
  reporting: 'https://www.googleapis.com/auth/playdeveloperreporting',
} as const
/** Folders of the bucket that hold what Octadash reads; sales and earnings stay out (RevenueCat brings revenue). */
const PREFIXES = [
  'stats/store_performance/',
  'stats/installs/',
  'stats/crashes/',
  'stats/ratings/',
  'reviews/',
] as const
/** Vitals days are calendar days in Los Angeles: the API's only time zone for DAILY. */
const VITALS_ZONE = 'America/Los_Angeles'

/** A package name: "com.example.app". */
export const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/

/** The service account in a JSON key file, or null when the text is not one. */
export function serviceAccountOf(text: string): ServiceAccount | null {
  try {
    const parsed = JSON.parse(text.trim()) as Record<string, unknown>
    if (parsed.type !== 'service_account') return null
    const clientEmail = typeof parsed.client_email === 'string' ? parsed.client_email.trim() : ''
    const privateKey = typeof parsed.private_key === 'string' ? parsed.private_key : ''
    if (!clientEmail.includes('@') || !privateKey) return null
    const key = createPrivateKey(privateKey)
    if (key.asymmetricKeyType !== 'rsa') return null
    return {
      clientEmail,
      privateKey,
      keyId: typeof parsed.private_key_id === 'string' ? parsed.private_key_id : '',
      projectId: typeof parsed.project_id === 'string' ? parsed.project_id : '',
    }
  } catch {
    return null
  }
}

/**
 * The bucket's name, whatever way it was pasted: "gs://pubsite_prod_rev_…",
 * with a folder after it, a console address, or the bare name. Null when it
 * is not a Play reports bucket.
 */
export function bucketOf(text: string): string | null {
  const trimmed = text.trim()
  const found = /pubsite_prod_[A-Za-z0-9_-]+/.exec(trimmed)
  if (!found) return null
  return found[0]
}

/** Package names from text: one per line, or separated by commas or spaces. Wrong ones are left out. */
export function packagesOf(text: string): string[] {
  const out = new Set<string>()
  for (const part of text.split(/[\s,;]+/)) {
    const name = part.trim()
    if (name && PACKAGE.test(name) && name.length <= 150) out.add(name)
  }
  return [...out]
}

const b64url = (data: Buffer | string) =>
  Buffer.from(data).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')

/** The signed assertion Google trades for an access token: RS256, valid one hour. */
export function googleAssertion(account: ServiceAccount, scope: string, now = Date.now()): string {
  const iat = Math.floor(now / 1000)
  const header = b64url(
    JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(account.keyId ? { kid: account.keyId } : {}) }),
  )
  const payload = b64url(
    JSON.stringify({ iss: account.clientEmail, scope, aud: TOKEN_URL, iat, exp: iat + 3600 }),
  )
  const input = `${header}.${payload}`
  const signature = sign('sha256', Buffer.from(input), createPrivateKey(account.privateKey))
  return `${input}.${b64url(signature)}`
}

/** One access token per account and scope, used until five minutes before it ends. */
const tokens = new Map<string, { token: string; until: number }>()

/** An OAuth access token for the service account and scope, kept until shortly before it expires. */
export async function googleAccessToken(
  account: ServiceAccount,
  scope: string,
  ctx: IntegrationContext,
): Promise<string> {
  const cacheKey = createHash('sha256')
    .update(`${account.clientEmail}|${scope}|${account.privateKey}`)
    .digest('hex')
  const now = Date.now()
  const known = tokens.get(cacheKey)
  if (known && known.until > now) return known.token
  const response = await ctx.fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: googleAssertion(account, scope, now),
    }).toString(),
    signal: ctx.signal,
  })
  const text = await response.text()
  let body: {
    access_token?: string
    expires_in?: number
    error?: string
    error_description?: string
  }
  try {
    body = JSON.parse(text)
  } catch {
    body = {}
  }
  if (!response.ok || !body.access_token)
    throw new StoreApiError(
      `Google refused the service account: ${[body.error, body.error_description].filter(Boolean).join(': ') || `HTTP ${response.status}`}`,
      response.status,
    )
  tokens.set(cacheKey, {
    token: body.access_token,
    until: now + Math.max(60, (body.expires_in ?? 3600) - 300) * 1000,
  })
  return body.access_token
}

/** Google's own words for an error, made clearer for the two that need a person. */
export function googleError(status: number, text: string, account?: ServiceAccount): string {
  let message = ''
  let reason = ''
  try {
    const parsed = JSON.parse(text) as {
      error?: { message?: string; status?: string; details?: { reason?: string }[] }
    }
    message = parsed.error?.message ?? ''
    reason = parsed.error?.details?.find((d) => d.reason)?.reason ?? parsed.error?.status ?? ''
  } catch {
    message = text.slice(0, 300)
  }
  if (
    reason === 'SERVICE_DISABLED' ||
    /has not been used in project|it is disabled|API has not been used/i.test(message)
  ) {
    const project = account?.projectId ? `?project=${encodeURIComponent(account.projectId)}` : ''
    return `The Google Play Developer Reporting API is off in the Google Cloud project of the service account. Turn it on at https://console.cloud.google.com/apis/library/playdeveloperreporting.googleapis.com${project} and Octadash reads the vitals at the next read.`
  }
  return message || `HTTP ${status}`
}

async function call<T>(
  config: PlayConfig,
  ctx: IntegrationContext,
  scope: keyof typeof SCOPES,
  url: string,
  init: { method?: 'GET' | 'POST'; body?: unknown } = {},
): Promise<T> {
  if (!url.startsWith(`${STORAGE}/`) && !url.startsWith(`${REPORTING}/`))
    throw new StoreApiError('unexpected address', 0)
  const account = serviceAccountOf(config.serviceAccount)
  if (!account) throw new StoreApiError('the JSON file is not a service account key', 0)
  const token = await googleAccessToken(account, SCOPES[scope], ctx)
  const response = await ctx.fetch(url, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: ctx.signal,
  })
  const text = await response.text()
  if (!response.ok)
    throw new StoreApiError(googleError(response.status, text, account), response.status)
  return (text ? JSON.parse(text) : {}) as T
}

/** What a bucket error means for the person who connects. */
function bucketError(err: unknown, config: PlayConfig): Error {
  if (!(err instanceof StoreApiError)) return err as Error
  const email = serviceAccountOf(config.serviceAccount)?.clientEmail ?? 'the service account'
  if (err.status === 403 || err.status === 401)
    return new StoreApiError(
      `${email} cannot read the reports bucket yet. In Play Console › Users and permissions, invite it with "View app information and download bulk reports" for the whole account (Google can take up to a day to let it in). Google said: ${err.message}`,
      err.status,
    )
  if (err.status === 404)
    return new StoreApiError(
      `No bucket ${config.bucket}. Copy the Cloud Storage URI again in Play Console › Download reports › Statistics.`,
      404,
    )
  return err
}

/** A bucket file name read: which report, app, month and breakdown; null for files Octadash does not read. */
export function playFileOf(
  name: string,
): Omit<PlayFile, 'generation' | 'updated' | 'size' | 'md5'> | null {
  const stats =
    /^stats\/(installs|crashes|ratings|store_performance)\/(?:installs|crashes|ratings|store_performance)_(.+)_(\d{6})_([a-z0-9_]+)\.csv$/.exec(
      name,
    )
  if (stats) {
    const [, kind, packageName, month, dimension] = stats as unknown as [
      string,
      PlayKind,
      string,
      string,
      string,
    ]
    if (!name.startsWith(`stats/${kind}/${kind}_`)) return null
    return { name, kind, packageName, month, dimension, report: `${kind}_${dimension}` }
  }
  const reviews = /^reviews\/reviews_(.+)_(\d{6})\.csv$/.exec(name)
  if (reviews)
    return {
      name,
      kind: 'reviews',
      packageName: reviews[1] as string,
      month: reviews[2] as string,
      dimension: '',
      report: 'reviews',
    }
  return null
}

/** The bucket's text: Play writes UTF-16 (with its byte order mark); UTF-8 is read too. */
export function decodeReport(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le')
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(2))
    swapped.swap16()
    return swapped.toString('utf16le')
  }
  // UTF-16 without a mark: every other byte of plain text is zero.
  if (bytes.length >= 4 && bytes[1] === 0 && bytes[3] === 0 && bytes[0] !== 0)
    return bytes.toString('utf16le')
  return bytes.toString('utf8').replace(/^﻿/, '')
}

/** Columns that hold numbers to add or average; every other column is kept as text. */
const METRIC =
  /\b(installs|uninstalls|upgrades|events|crashes|anrs|rating|acquisitions|visitors|conversion rate)$/i

/**
 * A report file's rows: the day apart, the numbers apart, and every other
 * column kept as it came, by name. Empty and "NA" numbers are left out (a
 * day without ratings has no average), never read as zero.
 */
export function readPlayReport(text: string, kind: PlayKind): StoreRow[] {
  const [header, ...lines] = parseTable(text)
  if (!header) return []
  const names = header.map((h) => h.trim())
  const dateName = kind === 'reviews' ? 'review submit date and time' : 'date'
  const dateAt = names.findIndex((n) => n.toLowerCase() === dateName)
  if (dateAt < 0) return []
  const out: StoreRow[] = []
  for (const line of lines) {
    const raw = (line[dateAt] ?? '').trim()
    if (!/^\d{4}-\d{2}-\d{2}/.test(raw)) continue
    const dims: Record<string, string> = {}
    const metrics: Record<string, number> = {}
    names.forEach((name, i) => {
      if (!name) return
      const value = (line[i] ?? '').trim()
      if (i === dateAt) {
        // Reviews keep their time; stats days are the date itself.
        if (kind === 'reviews') dims[name] = value
        return
      }
      if (METRIC.test(name)) {
        if (value === '' || /^n\/?a$/i.test(value)) return
        const n = Number(value.replace(/%$/, '').replace(/,/g, ''))
        if (Number.isFinite(n)) metrics[name] = n
        else dims[name] = value
      } else dims[name] = value
    })
    out.push({ date: raw.slice(0, 10), dims, metrics })
  }
  return out
}

interface DateTime {
  year?: number
  month?: number
  day?: number
}

const dayOfDateTime = (d?: DateTime) =>
  d?.year && d.month && d.day
    ? `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`
    : null

const dateTimeOf = (day: string) => {
  const [year, month, date] = day.split('-').map(Number)
  return { year, month, day: date, timeZone: { id: VITALS_ZONE } }
}

const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

interface MetricsRow {
  startTime?: DateTime
  dimensions?: { dimension?: string; stringValue?: string; int64Value?: string }[]
  metrics?: { metric?: string; decimalValue?: { value?: string } }[]
}

/** Vitals rows as kept: the day, the dimensions as text, the decimals as numbers. */
export function readVitalsRows(rows: MetricsRow[]): StoreRow[] {
  const out: StoreRow[] = []
  for (const row of rows) {
    const date = dayOfDateTime(row.startTime)
    if (!date) continue
    const dims: Record<string, string> = {}
    for (const d of row.dimensions ?? [])
      if (d.dimension) dims[d.dimension] = d.stringValue ?? d.int64Value ?? ''
    const metrics: Record<string, number> = {}
    for (const m of row.metrics ?? []) {
      const n = Number(m.decimalValue?.value ?? '')
      if (m.metric && m.decimalValue?.value !== undefined && Number.isFinite(n))
        metrics[m.metric] = n
    }
    out.push({ date, dims, metrics })
  }
  return out
}

interface ErrorIssue {
  name?: string
  type?: string
  cause?: string
  location?: string
  errorReportCount?: string
  distinctUsers?: string
  issueUri?: string
  lastErrorReportTime?: string
  firstAppVersion?: { versionCode?: string }
  lastAppVersion?: { versionCode?: string }
}

/** The top issues as rows of one day: each issue's words as text, its counts as numbers. */
export function readIssues(issues: ErrorIssue[], day: string): StoreRow[] {
  return issues.map((i) => ({
    date: day,
    dims: {
      issue: i.name ?? '',
      type: i.type ?? '',
      cause: (i.cause ?? '').slice(0, 500),
      location: (i.location ?? '').slice(0, 500),
      firstVersion: i.firstAppVersion?.versionCode ?? '',
      lastVersion: i.lastAppVersion?.versionCode ?? '',
      lastSeen: i.lastErrorReportTime ?? '',
      link: i.issueUri ?? '',
    },
    metrics: {
      errorReports: Number(i.errorReportCount ?? 0) || 0,
      users: Number(i.distinctUsers ?? 0) || 0,
    },
  }))
}

/**
 * The apps of the account: the ones the Reporting API lists, the ones with
 * files in the bucket, and the ones typed in the panel. When the Reporting
 * API could not be asked, the apps already known stay (none goes "gone"
 * because an API is off).
 */
export function accountApps(
  listed: PlayApp[] | null,
  files: PlayFile[],
  typed: string[],
  known: { id: string; name: string; goneAt: Date | null }[],
): { id: string; name: string; bundleId: string; sku: string }[] {
  const names = new Map<string, string>()
  for (const a of known) names.set(a.id, a.name)
  for (const a of listed ?? []) names.set(a.packageName, a.displayName)
  const ids = new Set<string>([
    ...(listed ?? []).map((a) => a.packageName),
    ...files.map((f) => f.packageName),
    ...typed,
    ...(listed === null ? known.filter((a) => !a.goneAt).map((a) => a.id) : []),
  ])
  return [...ids].sort().map((id) => ({ id, name: names.get(id) ?? id, bundleId: id, sku: '' }))
}

export const googlePlay = {
  id: 'google-play' as const,
  name: 'Google Play',
  keyHelp: {
    en: 'A service account made only for Octadash, with read access: in Play Console it needs "View app information and download bulk reports" for the whole account (global), and "View financial data" only if sales should come one day. Octadash reads the reports bucket and Android vitals and changes nothing. The JSON file is stored encrypted and never comes back to the browser.',
    'pt-BR':
      'Uma conta de serviço feita só para o Octadash, só de leitura: no Play Console ela precisa de "Ver informações do app e baixar relatórios em massa" para a conta toda (global), e "Ver dados financeiros" só se um dia as vendas forem lidas. O Octadash lê o bucket de relatórios e o Android vitals e não muda nada. O arquivo JSON fica guardado criptografado e nunca volta para o navegador.',
  } satisfies LocalizedText,
  keyGuide: {
    url: 'https://console.cloud.google.com/iam-admin/serviceaccounts',
    steps: [
      {
        en: 'In Google Cloud › IAM › Service accounts, create a service account named octadash (no role in the project is needed).',
        'pt-BR':
          'No Google Cloud › IAM › Contas de serviço, crie uma conta de serviço chamada octadash (não precisa de papel no projeto).',
      },
      {
        en: 'Open it › Keys › Add key › Create new key › JSON, and keep the file it downloads.',
        'pt-BR':
          'Abra a conta › Chaves › Adicionar chave › Criar nova chave › JSON, e guarde o arquivo que ele baixa.',
      },
      {
        en: 'In the same project, turn on the Google Play Developer Reporting API (APIs and services › Library).',
        'pt-BR':
          'No mesmo projeto, ative a Google Play Developer Reporting API (APIs e serviços › Biblioteca).',
      },
      {
        en: 'In Play Console › Users and permissions › Invite new users, paste the service account email and give, under Account permissions, "View app information and download bulk reports".',
        'pt-BR':
          'No Play Console › Usuários e permissões › Convidar novos usuários, cole o e-mail da conta de serviço e dê, em Permissões da conta, "Ver informações do app e baixar relatórios em massa".',
      },
      {
        en: 'In Play Console › Download reports › Statistics, click "Copy Cloud Storage URI" (it starts with gs://pubsite_prod_).',
        'pt-BR':
          'No Play Console › Baixar relatórios › Estatísticas, clique em "Copiar URI do Cloud Storage" (começa com gs://pubsite_prod_).',
      },
    ],
  } satisfies SetupGuide,

  /**
   * Whether the service account signs in and can list the bucket. The
   * vitals are checked apart: an API that is off does not stop the reports.
   */
  async check(
    config: PlayConfig,
    ctx: IntegrationContext,
  ): Promise<TestResult & { signedIn: boolean; vitals?: string }> {
    const account = serviceAccountOf(config.serviceAccount)
    if (!account) return { ok: false, signedIn: false, message: 'not a service account key' }
    try {
      await googleAccessToken(account, SCOPES.storage, ctx)
    } catch (err) {
      return { ok: false, signedIn: false, message: (err as Error).message }
    }
    let vitals: string | undefined
    try {
      await call(config, ctx, 'reporting', `${REPORTING}/apps:search?pageSize=1`)
    } catch (err) {
      vitals = (err as Error).message
    }
    try {
      await call(
        config,
        ctx,
        'storage',
        `${STORAGE}/b/${encodeURIComponent(config.bucket)}/o?maxResults=1&prefix=stats%2F&fields=nextPageToken`,
      )
      return { ok: true, signedIn: true, ...(vitals ? { vitals } : {}) }
    } catch (err) {
      return {
        ok: false,
        signedIn: true,
        message: bucketError(err, config).message,
        ...(vitals ? { vitals } : {}),
      }
    }
  },

  /** The apps the service account sees, from the Reporting API. */
  async apps(config: PlayConfig, ctx: IntegrationContext): Promise<PlayApp[]> {
    const out: PlayApp[] = []
    let token = ''
    for (let page = 0; page < 20; page++) {
      const body = await call<{
        apps?: { packageName?: string; displayName?: string }[]
        nextPageToken?: string
      }>(
        config,
        ctx,
        'reporting',
        `${REPORTING}/apps:search?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`,
      )
      for (const a of body.apps ?? [])
        if (a.packageName)
          out.push({ packageName: a.packageName, displayName: a.displayName || a.packageName })
      if (!body.nextPageToken) break
      token = body.nextPageToken
    }
    return out
  },

  /** Every file of the bucket that Octadash reads, with when Google last wrote it. */
  async files(config: PlayConfig, ctx: IntegrationContext): Promise<PlayFile[]> {
    const out: PlayFile[] = []
    try {
      for (const prefix of PREFIXES) {
        let token = ''
        for (let page = 0; page < 100; page++) {
          const body = await call<{
            items?: {
              name?: string
              generation?: string
              updated?: string
              size?: string
              md5Hash?: string
              contentEncoding?: string
            }[]
            nextPageToken?: string
          }>(
            config,
            ctx,
            'storage',
            `${STORAGE}/b/${encodeURIComponent(config.bucket)}/o?prefix=${encodeURIComponent(prefix)}&maxResults=1000&fields=nextPageToken,items(name,generation,updated,size,md5Hash,contentEncoding)${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`,
          )
          for (const item of body.items ?? []) {
            const file = item.name ? playFileOf(item.name) : null
            if (!file || !item.generation) continue
            out.push({
              ...file,
              generation: item.generation,
              updated: (item.updated ?? '').slice(0, 10),
              size: Number(item.size ?? -1),
              md5: item.md5Hash ?? '',
              contentEncoding: item.contentEncoding ?? '',
            })
          }
          if (!body.nextPageToken) break
          token = body.nextPageToken
        }
      }
    } catch (err) {
      throw bucketError(err, config)
    }
    return out
  },

  /** Downloads one file (the generation listed), checks its size and md5, and reads its rows. */
  async download(config: PlayConfig, ctx: IntegrationContext, file: PlayFile): Promise<StoreRow[]> {
    const account = serviceAccountOf(config.serviceAccount)
    if (!account) throw new StoreApiError('the JSON file is not a service account key', 0)
    const token = await googleAccessToken(account, SCOPES.storage, ctx)
    const response = await ctx.fetch(
      `${STORAGE}/b/${encodeURIComponent(config.bucket)}/o/${encodeURIComponent(file.name)}?alt=media&generation=${encodeURIComponent(file.generation)}`,
      { headers: { authorization: `Bearer ${token}` }, signal: ctx.signal },
    )
    if (!response.ok)
      throw bucketError(
        new StoreApiError(
          googleError(response.status, await response.text(), account),
          response.status,
        ),
        config,
      )
    let bytes = Buffer.from(await response.arrayBuffer())
    const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b
    // A file Google stored with gzip encoding is served decompressed (the
    // fetch undoes the transfer encoding), so its listed size and md5, which
    // are of the compressed bytes, cannot be checked against what arrived.
    const transcoded = !gzipped && /gzip/i.test(file.contentEncoding ?? '')
    if (!transcoded) {
      if (file.size >= 0 && bytes.length !== file.size)
        throw new StoreApiError(`file came with ${bytes.length} bytes, Google said ${file.size}`, 0)
      if (file.md5 && createHash('md5').update(bytes).digest('base64') !== file.md5)
        throw new StoreApiError('file checksum does not match', 0)
    }
    if (gzipped) bytes = gunzipSync(bytes)
    return readPlayReport(decodeReport(bytes), file.kind)
  },

  /**
   * One vitals metric set of an app, by day, for the days Google has (up to
   * `days` back from the last one), overall and by app version.
   */
  async vitals(
    config: PlayConfig,
    ctx: IntegrationContext,
    packageName: string,
    set: VitalsSet,
    days: number,
  ): Promise<{ overall: StoreRow[]; byVersion: StoreRow[]; through: string | null }> {
    const base = `${REPORTING}/apps/${encodeURIComponent(packageName)}/${set}`
    const info = await call<{
      freshnessInfo?: { freshnesses?: { aggregationPeriod?: string; latestEndTime?: DateTime }[] }
    }>(config, ctx, 'reporting', base)
    const end = dayOfDateTime(
      info.freshnessInfo?.freshnesses?.find((f) => f.aggregationPeriod === 'DAILY')?.latestEndTime,
    )
    if (!end) return { overall: [], byVersion: [], through: null }
    const start = addDays(end, -days)
    const query = async (dimensions: string[]) => {
      const rows: MetricsRow[] = []
      let pageToken = ''
      for (let page = 0; page < 20; page++) {
        const body = await call<{ rows?: MetricsRow[]; nextPageToken?: string }>(
          config,
          ctx,
          'reporting',
          `${base}:query`,
          {
            method: 'POST',
            body: {
              timelineSpec: {
                aggregationPeriod: 'DAILY',
                startTime: dateTimeOf(start),
                endTime: dateTimeOf(end),
              },
              dimensions,
              metrics: VITALS[set].metrics,
              pageSize: 10000,
              ...(pageToken ? { pageToken } : {}),
            },
          },
        )
        rows.push(...(body.rows ?? []))
        if (!body.nextPageToken) break
        pageToken = body.nextPageToken
      }
      return readVitalsRows(rows)
    }
    const [overall, byVersion] = [await query([]), await query(['versionCode'])]
    return { overall, byVersion, through: addDays(end, -1) }
  },

  /** The top issues of the last weeks (Google's default window), most reports first. */
  async issues(
    config: PlayConfig,
    ctx: IntegrationContext,
    packageName: string,
    day: string,
  ): Promise<StoreRow[]> {
    const body = await call<{ errorIssues?: ErrorIssue[] }>(
      config,
      ctx,
      'reporting',
      `${REPORTING}/apps/${encodeURIComponent(packageName)}/errorIssues:search?pageSize=50&orderBy=${encodeURIComponent('errorReportCount desc')}`,
    )
    return readIssues(body.errorIssues ?? [], day)
  },
}

export type GooglePlay = typeof googlePlay
