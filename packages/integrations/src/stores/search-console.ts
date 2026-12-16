import type { IntegrationContext, LocalizedText, SetupGuide, TestResult } from '../types'
import { googleAccessToken, type ServiceAccount, serviceAccountOf } from './google-play'
import { StoreApiError, type StoreRow } from './types'

/**
 * Google Search Console: how often each site shows up in Google Search, how
 * often people click and at what position, by day, by query and by page.
 * Octadash signs in as a service account the owner adds as a user of each
 * property (OAuth2 server to server, like Google Play): no Google app to
 * verify, and the same file works for every property it is added to. Only
 * reads; only finalized days (Google settles a day two or three days later).
 * https://developers.google.com/webmaster-tools/v1/searchanalytics/query
 */

export interface SearchConsoleConfig {
  /** The service account's JSON key file, as text. */
  serviceAccount: string
}

/** A property the service account can read: "sc-domain:example.com" or "https://www.example.com/". */
export interface SearchSite {
  siteUrl: string
  /** siteOwner, siteFullUser, siteRestrictedUser; siteUnverifiedUser cannot read. */
  permission: string
}

/** What each kind of row is kept as in store_rows, and the dimension it splits by. */
export const SEARCH_REPORTS = {
  days: { report: 'search_days', dimension: null },
  queries: { report: 'search_queries', dimension: 'query' },
  pages: { report: 'search_pages', dimension: 'page' },
  countries: { report: 'search_countries', dimension: 'country' },
  devices: { report: 'search_devices', dimension: 'device' },
} as const

export type SearchReport = keyof typeof SEARCH_REPORTS

/** Rows kept per day for a split: the API returns the top ones by clicks. */
export const SEARCH_ROWS_PER_DAY = 1000

const API = 'https://www.googleapis.com/webmasters/v3'
const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly'

/** The name a person reads for a property: the domain, or the address without its scheme. */
export function siteName(siteUrl: string): string {
  if (siteUrl.startsWith('sc-domain:')) return siteUrl.slice('sc-domain:'.length)
  return siteUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')
}

/** What Google said, in words a person can act on. */
export function searchConsoleError(status: number, text: string, account?: ServiceAccount) {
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
    return `The Google Search Console API is off in the Google Cloud project of the service account. Turn it on at https://console.cloud.google.com/apis/library/searchconsole.googleapis.com${project} and Octadash reads at the next read.`
  }
  if (status === 403)
    return `${message || 'Not allowed'}. Add the service account email as a user of this property in Search Console › Settings › Users and permissions.`
  return message || `HTTP ${status}`
}

async function call<T>(
  config: SearchConsoleConfig,
  ctx: IntegrationContext,
  path: string,
  body?: unknown,
): Promise<T> {
  const account = serviceAccountOf(config.serviceAccount)
  if (!account) throw new StoreApiError('the JSON file is not a service account key', 0)
  const token = await googleAccessToken(account, SCOPE, ctx)
  const response = await ctx.fetch(`${API}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: ctx.signal,
  })
  const text = await response.text()
  if (!response.ok)
    throw new StoreApiError(searchConsoleError(response.status, text, account), response.status)
  return (text ? JSON.parse(text) : {}) as T
}

interface ApiRow {
  keys?: string[]
  clicks?: number
  impressions?: number
  ctr?: number
  position?: number
}

const metricsOf = (r: ApiRow) => ({
  clicks: r.clicks ?? 0,
  impressions: r.impressions ?? 0,
  ctr: r.ctr ?? 0,
  position: r.position ?? 0,
})

/** Rows of a query grouped by date: one per day, nothing split. */
export function readDays(rows: ApiRow[]): StoreRow[] {
  return rows.flatMap((r) => {
    const date = r.keys?.[0]
    return date ? [{ date, dims: {}, metrics: metricsOf(r) }] : []
  })
}

/** Rows of one day split by a dimension (query, page, country, device). */
export function readSplit(rows: ApiRow[], day: string, dimension: string): StoreRow[] {
  return rows.flatMap((r) => {
    const value = r.keys?.[0]
    return value === undefined
      ? []
      : [{ date: day, dims: { [dimension]: value }, metrics: metricsOf(r) }]
  })
}

export const searchConsole = {
  id: 'search-console' as const,
  name: 'Google Search Console',
  keyHelp: {
    en: 'A service account made only for Octadash. In Search Console, add its email as a user of each site (Restricted is enough): Octadash only reads how the site shows up in Google Search and changes nothing. The JSON file is stored encrypted and never comes back to the browser. The same file can serve Google Play.',
    'pt-BR':
      'Uma conta de serviço feita só para o Octadash. No Search Console, adicione o e-mail dela como usuário de cada site (Restrito basta): o Octadash só lê como o site aparece na Busca do Google e não muda nada. O arquivo JSON fica guardado criptografado e nunca volta para o navegador. O mesmo arquivo pode servir para o Google Play.',
  } satisfies LocalizedText,
  keyGuide: {
    url: 'https://console.cloud.google.com/iam-admin/serviceaccounts',
    steps: [
      {
        en: 'In Google Cloud › IAM › Service accounts, create a service account named octadash (no role in the project is needed), or reuse the one of Google Play.',
        'pt-BR':
          'No Google Cloud › IAM › Contas de serviço, crie uma conta de serviço chamada octadash (não precisa de papel no projeto), ou use a mesma do Google Play.',
      },
      {
        en: 'Open it › Keys › Add key › Create new key › JSON, and keep the file it downloads.',
        'pt-BR':
          'Abra a conta › Chaves › Adicionar chave › Criar nova chave › JSON, e guarde o arquivo que ele baixa.',
      },
      {
        en: 'In the same project, turn on the Google Search Console API (APIs and services › Library).',
        'pt-BR':
          'No mesmo projeto, ative a Google Search Console API (APIs e serviços › Biblioteca).',
      },
      {
        en: 'In Search Console, for each site: Settings › Users and permissions › Add user, paste the service account email and pick Restricted.',
        'pt-BR':
          'No Search Console, em cada site: Configurações › Usuários e permissões › Adicionar usuário, cole o e-mail da conta de serviço e escolha Restrito.',
      },
    ],
  } satisfies SetupGuide,

  /** Whether the service account signs in and lists its sites. */
  async check(
    config: SearchConsoleConfig,
    ctx: IntegrationContext,
  ): Promise<TestResult & { signedIn: boolean }> {
    const account = serviceAccountOf(config.serviceAccount)
    if (!account) return { ok: false, signedIn: false, message: 'not a service account key' }
    try {
      await googleAccessToken(account, SCOPE, ctx)
    } catch (err) {
      return { ok: false, signedIn: false, message: (err as Error).message }
    }
    try {
      await call(config, ctx, '/sites')
      return { ok: true, signedIn: true }
    } catch (err) {
      return { ok: false, signedIn: true, message: (err as Error).message }
    }
  },

  /** The properties the service account was added to and can read. */
  async sites(config: SearchConsoleConfig, ctx: IntegrationContext): Promise<SearchSite[]> {
    const body = await call<{ siteEntry?: { siteUrl?: string; permissionLevel?: string }[] }>(
      config,
      ctx,
      '/sites',
    )
    return (body.siteEntry ?? [])
      .filter((s) => s.siteUrl && s.permissionLevel !== 'siteUnverifiedUser')
      .map((s) => ({ siteUrl: s.siteUrl as string, permission: s.permissionLevel ?? '' }))
  },

  /** Clicks, impressions, CTR and position per finalized day, from `from` to `to`. */
  async days(
    config: SearchConsoleConfig,
    ctx: IntegrationContext,
    siteUrl: string,
    from: string,
    to: string,
  ): Promise<StoreRow[]> {
    const body = await call<{ rows?: ApiRow[] }>(
      config,
      ctx,
      `/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
      { startDate: from, endDate: to, dimensions: ['date'], type: 'web', rowLimit: 25_000 },
    )
    return readDays(body.rows ?? [])
  },

  /** The top rows of one day split by a dimension, most clicked first. */
  async split(
    config: SearchConsoleConfig,
    ctx: IntegrationContext,
    siteUrl: string,
    day: string,
    report: Exclude<SearchReport, 'days'>,
  ): Promise<StoreRow[]> {
    const dimension = SEARCH_REPORTS[report].dimension
    const body = await call<{ rows?: ApiRow[] }>(
      config,
      ctx,
      `/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
      {
        startDate: day,
        endDate: day,
        dimensions: [dimension],
        type: 'web',
        rowLimit: SEARCH_ROWS_PER_DAY,
      },
    )
    return readSplit(body.rows ?? [], day, dimension)
  },
}

export type SearchConsole = typeof searchConsole
