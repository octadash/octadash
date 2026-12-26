import { createHash, createPrivateKey, sign } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import type { IntegrationContext } from '../types'
import {
  type StoreAccess,
  StoreApiError,
  type StoreApp,
  type StoreConfig,
  type StoreInstance,
  type StorePlatform,
  type StoreReport,
  type StoreReportRequest,
  type StoreRow,
  type StoreSegment,
} from './types'

/**
 * App Store Connect: the Analytics Reports API. Octadash signs a short token
 * with the team key (.p8), lists the apps, asks Apple once per app for the
 * past (ONE_TIME_SNAPSHOT) and for every day from now on (ONGOING), then
 * downloads each daily file of the reports it reads. Apple makes the first
 * files a day or two after the request.
 * https://developer.apple.com/documentation/appstoreconnectapi/downloading-analytics-reports
 */

const API = 'https://api.appstoreconnect.apple.com'

/** Columns that hold numbers to add; every other column is kept as text. */
export const STORE_METRICS = new Set([
  'counts',
  'unique counts',
  'sessions',
  'total session duration',
  'unique devices',
  'crashes',
  // App Store Purchases (Analytics Reports).
  'purchases',
  'proceeds in usd',
  'sales in usd',
  'paying users',
  // Summary Sales Report (salesReports).
  'units',
  'customer price',
  'developer proceeds',
])

const b64url = (data: Buffer | string) =>
  Buffer.from(data).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')

/** The private key as PEM, whatever way it was pasted (with or without its first and last lines). */
export function pemOf(text: string): string {
  const trimmed = text.trim()
  if (trimmed.includes('-----BEGIN')) return `${trimmed}\n`
  const body = trimmed.replace(/\s+/g, '')
  const lines = body.match(/.{1,64}/g) ?? []
  return `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----\n`
}

/** Whether the text is an EC private key Apple's tokens can be signed with. */
export function readsAsKey(text: string): boolean {
  try {
    const key = createPrivateKey(pemOf(text))
    return key.asymmetricKeyType === 'ec'
  } catch {
    return false
  }
}

/**
 * The token Apple asks for: ES256 signed with the key, `kid` the Key ID,
 * `iss` the Issuer ID, audience appstoreconnect-v1, valid at most 20 minutes.
 */
export function appStoreToken(config: StoreConfig, now = Date.now()): string {
  const iat = Math.floor(now / 1000)
  const header = b64url(JSON.stringify({ alg: 'ES256', kid: config.keyId.trim(), typ: 'JWT' }))
  const payload = b64url(
    JSON.stringify({
      iss: config.issuerId.trim(),
      iat,
      exp: iat + 15 * 60,
      aud: 'appstoreconnect-v1',
    }),
  )
  const input = `${header}.${payload}`
  const signature = sign('sha256', Buffer.from(input), {
    key: createPrivateKey(pemOf(config.privateKey)),
    dsaEncoding: 'ieee-p1363',
  })
  return `${input}.${b64url(signature)}`
}

/** One token per key, used for 10 of its 15 minutes. */
const tokens = new Map<string, { token: string; until: number }>()

function tokenFor(config: StoreConfig): string {
  const cacheKey = createHash('sha256')
    .update(`${config.issuerId}|${config.keyId}|${config.privateKey}`)
    .digest('hex')
  const now = Date.now()
  const known = tokens.get(cacheKey)
  if (known && known.until > now) return known.token
  const token = appStoreToken(config, now)
  tokens.set(cacheKey, { token, until: now + 10 * 60_000 })
  return token
}

interface JsonApiList<T> {
  data: T[]
  links?: { next?: string | null }
}

interface Resource<A> {
  id: string
  attributes?: A
}

/** Apple's own words for an error: "The request requires the Admin role". */
function errorText(status: number, body: string): string {
  try {
    const parsed = JSON.parse(body) as { errors?: { title?: string; detail?: string }[] }
    const first = parsed.errors?.[0]
    if (first) return [first.title, first.detail].filter(Boolean).join(': ')
  } catch {
    // Not JSON.
  }
  return body.slice(0, 300) || `HTTP ${status}`
}

async function call<T>(
  config: StoreConfig,
  ctx: IntegrationContext,
  path: string,
  init: { method?: 'GET' | 'POST'; body?: unknown } = {},
): Promise<T> {
  const url = path.startsWith('https://') ? path : `${API}${path}`
  if (!url.startsWith(`${API}/`)) throw new StoreApiError('unexpected address', 0)
  const response = await ctx.fetch(url, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${tokenFor(config)}`,
      accept: 'application/json',
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: ctx.signal,
  })
  const text = await response.text()
  if (!response.ok) throw new StoreApiError(errorText(response.status, text), response.status)
  return JSON.parse(text) as T
}

/** Every page of a list (at most `pages`). */
async function all<T>(
  config: StoreConfig,
  ctx: IntegrationContext,
  path: string,
  pages = 50,
): Promise<T[]> {
  const out: T[] = []
  let next: string | null = path
  for (let page = 0; next && page < pages; page++) {
    const list: JsonApiList<T> = await call<JsonApiList<T>>(config, ctx, next)
    out.push(...list.data)
    next = list.links?.next ?? null
  }
  return out
}

/** Splits text in rows and columns: tab separated when the header has a tab, else comma; quotes honored. */
export function parseTable(text: string): string[][] {
  const firstLine = text.slice(0, Math.max(0, text.indexOf('\n')) || text.length)
  const sep = firstLine.includes('\t') ? '\t' : ','
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += c
      continue
    }
    if (c === '"' && field === '') quoted = true
    else if (c === sep) {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      field = ''
      if (row.length > 1 || row[0] !== '') rows.push(row)
      row = []
    } else field += c
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    if (row.length > 1 || row[0] !== '') rows.push(row)
  }
  return rows
}

/** "2026-11-30" from the Date column ("2026-11-30" or "11/30/2026"). */
function dayOf(value: string): string | null {
  const v = value.trim()
  if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10)
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v)
  if (us) return `${us[3]}-${us[1]?.padStart(2, '0')}-${us[2]?.padStart(2, '0')}`
  return null
}

/**
 * A report file's rows: the Date column apart, the numbers of STORE_METRICS
 * apart, and every other column kept as it came (by name: Apple may move
 * columns). Rows without a date are not report rows.
 */
export function readReport(text: string, dateColumn = 'date'): StoreRow[] {
  const [header, ...lines] = parseTable(text.replace(/^﻿/, ''))
  if (!header) return []
  const names = header.map((h) => h.trim())
  const dateAt = names.findIndex((n) => n.toLowerCase() === dateColumn)
  if (dateAt < 0) return []
  const out: StoreRow[] = []
  for (const line of lines) {
    const date = dayOf(line[dateAt] ?? '')
    if (!date) continue
    const dims: Record<string, string> = {}
    const metrics: Record<string, number> = {}
    names.forEach((name, i) => {
      if (i === dateAt || !name) return
      const value = (line[i] ?? '').trim()
      if (STORE_METRICS.has(name.toLowerCase())) {
        const n = Number(value.replace(/,/g, ''))
        metrics[name] = Number.isFinite(n) ? n : 0
      } else dims[name] = value
    })
    out.push({ date, dims, metrics })
  }
  return out
}

/**
 * A Summary Sales Report's rows. Same shape as `readReport`; its day is the
 * Begin Date column (a daily report covers one day).
 */
export function readSalesReport(text: string): StoreRow[] {
  return readReport(text, 'begin date')
}

/** A vendor number as App Store Connect shows it: digits only. */
export const isVendorNumber = (value: string) => /^\d{6,12}$/.test(value)

/**
 * One day of the Summary Sales Report, for every app of the vendor. Apple
 * answers 404 both for a day with no sales (an answer: no rows) and for a day
 * whose report is not made yet (null: ask again later), told apart by its
 * words. Any other refusal is an error.
 * https://developer.apple.com/documentation/appstoreconnectapi/get-v1-salesreports
 */
async function salesDay(
  config: StoreConfig,
  ctx: IntegrationContext,
  vendorNumber: string,
  day: string,
): Promise<StoreRow[] | null> {
  const ask = (version: string) => {
    const query = new URLSearchParams({
      'filter[frequency]': 'DAILY',
      'filter[reportDate]': day,
      'filter[reportSubType]': 'SUMMARY',
      'filter[reportType]': 'SALES',
      'filter[vendorNumber]': vendorNumber,
      'filter[version]': version,
    })
    return ctx.fetch(`${API}/v1/salesReports?${query}`, {
      headers: {
        authorization: `Bearer ${tokenFor(config)}`,
        accept: 'application/a-gzip, application/json',
      },
      signal: ctx.signal,
    })
  }
  let response = await ask('1_0')
  let refused = response.ok ? '' : await response.text()
  // Apple has moved the version before and then names the new one: ask again with it.
  const moved = /latest version for this report is (\d+_\d+)/i.exec(refused)?.[1]
  if (moved && moved !== '1_0') {
    response = await ask(moved)
    refused = response.ok ? '' : await response.text()
  }
  if (!response.ok) {
    const message = errorText(response.status, refused)
    if (response.status === 404 && /no sales/i.test(message)) return []
    if (response.status === 404 && /not (yet )?available|not ready/i.test(message)) return null
    throw new StoreApiError(message, response.status)
  }
  const bytes = Buffer.from(await response.arrayBuffer())
  const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b
  return readSalesReport((gzipped ? gunzipSync(bytes) : bytes).toString('utf8'))
}

export const appStoreConnect: StorePlatform = {
  id: 'app-store-connect',
  name: 'App Store Connect',
  categories: ['APP_STORE_ENGAGEMENT', 'APP_STORE_COMMERCE', 'APP_USAGE'],
  keyHelp: {
    en: 'A Team key with the Admin role: only Admin can ask Apple to start making the reports (the first ones take 1 to 2 days). Octadash reads the apps and their analytics reports and changes nothing else. The .p8 file is stored encrypted and never comes back to the browser.',
    'pt-BR':
      'Uma chave de equipe (Team key) com papel Admin: só Admin pode pedir à Apple que comece a gerar os relatórios (os primeiros levam 1 a 2 dias). O Octadash lê os apps e os relatórios de análise deles e não muda mais nada. O arquivo .p8 fica guardado criptografado e nunca volta para o navegador.',
  },
  keyGuide: {
    url: 'https://appstoreconnect.apple.com/access/integrations/api',
    steps: [
      {
        en: 'Open App Store Connect › Users and Access › Integrations › App Store Connect API, tab Team Keys.',
        'pt-BR':
          'Abra o App Store Connect › Users and Access › Integrations › App Store Connect API, aba Team Keys (em português se a conta estiver em português).',
      },
      {
        en: 'Copy the Issuer ID shown above the list.',
        'pt-BR': 'Copie o Issuer ID que aparece acima da lista.',
      },
      {
        en: 'Click + (Generate API Key), name it Octadash, pick the Admin access and generate it.',
        'pt-BR':
          'Clique em + (Generate API Key), dê o nome Octadash, escolha o acesso Admin e gere a chave.',
      },
      {
        en: 'Copy its Key ID and download the .p8 file (Apple lets you download it only once).',
        'pt-BR': 'Copie o Key ID dela e baixe o arquivo .p8 (a Apple deixa baixar uma vez só).',
      },
    ],
  },

  async check(config, ctx) {
    try {
      if (!readsAsKey(config.privateKey))
        return { ok: false, message: 'the .p8 file is not a private key' }
      await call(config, ctx, '/v1/apps?limit=1&fields[apps]=name')
      return { ok: true }
    } catch (err) {
      return { ok: false, message: (err as Error).message }
    }
  },

  async apps(config, ctx) {
    const list = await all<Resource<{ name?: string; bundleId?: string; sku?: string }>>(
      config,
      ctx,
      '/v1/apps?limit=200&fields[apps]=name,bundleId,sku',
    )
    return list.map(
      (a): StoreApp => ({
        id: a.id,
        name: a.attributes?.name ?? a.id,
        bundleId: a.attributes?.bundleId ?? '',
        sku: a.attributes?.sku ?? '',
      }),
    )
  },

  async requests(config, ctx, appId) {
    const list = await all<
      Resource<{ accessType?: StoreAccess; stoppedDueToInactivity?: boolean }>
    >(config, ctx, `/v1/apps/${encodeURIComponent(appId)}/analyticsReportRequests?limit=200`)
    return list.map(
      (r): StoreReportRequest => ({
        id: r.id,
        access: r.attributes?.accessType ?? 'ONGOING',
        stopped: r.attributes?.stoppedDueToInactivity === true,
      }),
    )
  },

  async request(config, ctx, appId, access) {
    const created = await call<{
      data: Resource<{ accessType?: StoreAccess; stoppedDueToInactivity?: boolean }>
    }>(config, ctx, '/v1/analyticsReportRequests', {
      method: 'POST',
      body: {
        data: {
          type: 'analyticsReportRequests',
          attributes: { accessType: access },
          relationships: { app: { data: { type: 'apps', id: appId } } },
        },
      },
    })
    return { id: created.data.id, access, stopped: false }
  },

  async reports(config, ctx, requestId) {
    const list = await all<Resource<{ name?: string; category?: string }>>(
      config,
      ctx,
      `/v1/analyticsReportRequests/${encodeURIComponent(requestId)}/reports?limit=200`,
    )
    return list.map(
      (r): StoreReport => ({
        id: r.id,
        name: r.attributes?.name ?? r.id,
        category: r.attributes?.category ?? '',
      }),
    )
  },

  async instances(config, ctx, reportId) {
    const list = await all<Resource<{ granularity?: string; processingDate?: string }>>(
      config,
      ctx,
      `/v1/analyticsReports/${encodeURIComponent(reportId)}/instances?limit=200&filter[granularity]=DAILY`,
    )
    return list.map(
      (i): StoreInstance => ({
        id: i.id,
        granularity: i.attributes?.granularity ?? 'DAILY',
        processingDate: i.attributes?.processingDate ?? '',
      }),
    )
  },

  async segments(config, ctx, instanceId) {
    const list = await all<Resource<{ url?: string; checksum?: string; sizeInBytes?: number }>>(
      config,
      ctx,
      `/v1/analyticsReportInstances/${encodeURIComponent(instanceId)}/segments?limit=200`,
    )
    return list.flatMap((s): StoreSegment[] =>
      s.attributes?.url
        ? [
            {
              id: s.id,
              url: s.attributes.url,
              checksum: (s.attributes.checksum ?? '').toLowerCase(),
              sizeInBytes: s.attributes.sizeInBytes ?? -1,
            },
          ]
        : [],
    )
  },

  salesDay,

  async download(segment, ctx) {
    // A signed address on Apple's storage: no Authorization header.
    const response = await ctx.fetch(segment.url, { signal: ctx.signal })
    if (!response.ok) throw new StoreApiError(`file: HTTP ${response.status}`, response.status)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (segment.sizeInBytes >= 0 && bytes.length !== segment.sizeInBytes)
      throw new StoreApiError(
        `file came with ${bytes.length} bytes, Apple said ${segment.sizeInBytes}`,
        0,
      )
    if (segment.checksum && createHash('md5').update(bytes).digest('hex') !== segment.checksum)
      throw new StoreApiError('file checksum does not match', 0)
    const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b
    return readReport((gzipped ? gunzipSync(bytes) : bytes).toString('utf8'))
  },
}
