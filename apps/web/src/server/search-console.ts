import { randomBytes, randomUUID } from 'node:crypto'
import { decryptSecret, encryptSecret } from '@octadash/core'
import {
  createConnection,
  getConnection,
  listConnectionApps,
  listConnections,
  listProductApps,
  markConnection,
  type SearchSummary,
  saveStoreApps,
  searchConsoleSummary,
  updateConnection,
} from '@octadash/db'
import {
  type SearchConsoleConfig,
  searchConsole,
  serviceAccountOf,
  siteName,
} from '@octadash/integrations'
import { services } from './context'

/**
 * Google Search Console: the service account of the organization (its JSON
 * key file, pasted only in the panel, encrypted at once and never sent back),
 * the sites it was added to and the product each belongs to, and what a
 * product's sites did in Google Search.
 */

export type SearchConsoleError = 'file' | 'key' | 'notFound'

export type SearchConsoleResult<T = object> =
  ({ ok: true } & T) | { ok: false; error: SearchConsoleError; message?: string }

/** What each failure means, for a person or an AI app. */
export const SEARCH_CONSOLE_ERRORS: Record<SearchConsoleError, string> = {
  file: 'The JSON file is missing or is not a service account key (Google Cloud › IAM › Service accounts › Keys › JSON).',
  key: 'Google refused the service account key: make a new JSON key for it and try again.',
  notFound: 'No such account or site.',
}

const ctx = () => ({ fetch, signal: AbortSignal.timeout(25_000) })

/** A Search Console account of the organization, or null. */
export async function searchConsoleConnection(orgId: string, id: string) {
  const connection = await getConnection(services().db, orgId, id)
  return connection && connection.integration === searchConsole.id ? connection : null
}

/** Every Search Console account of the organization. */
export async function searchConsoleConnections(orgId: string) {
  return (await listConnections(services().db, orgId)).filter(
    (c) => c.integration === searchConsole.id,
  )
}

export function searchConsoleConfigOf(row: { secrets: string }): SearchConsoleConfig {
  const stored = JSON.parse(row.secrets) as Record<string, string>
  try {
    return {
      serviceAccount: stored.serviceAccount
        ? decryptSecret(stored.serviceAccount, services().env.OCTADASH_SECRET)
        : '',
    }
  } catch {
    return { serviceAccount: '' }
  }
}

/** What the account page shows: the service account's email and project, nothing secret. */
export function searchConsoleDetails(row: { secrets: string; key_hint: string }) {
  const account = serviceAccountOf(searchConsoleConfigOf(row).serviceAccount)
  return { email: account?.clientEmail ?? row.key_hint, project: account?.projectId ?? '' }
}

const sealed = (config: SearchConsoleConfig) =>
  JSON.stringify({
    serviceAccount: encryptSecret(config.serviceAccount, services().env.OCTADASH_SECRET),
  })

/** Lists the sites now and saves them; never throws. Returns how many, or the error. */
async function listSites(orgId: string, connectionId: string, config: SearchConsoleConfig) {
  const { db } = services()
  try {
    const sites = await searchConsole.sites(config, ctx())
    await saveStoreApps(
      db,
      orgId,
      connectionId,
      sites.map((s) => ({ id: s.siteUrl, name: siteName(s.siteUrl), bundleId: '', sku: '' })),
      new Date(),
    )
    await markConnection(db, connectionId, { status: 'ok', lastError: null })
    return { sites: sites.length }
  } catch (err) {
    const message = (err as Error).message.slice(0, 500)
    await markConnection(db, connectionId, { status: 'failing', lastError: message })
    return { sites: 0, sitesError: message }
  }
}

/**
 * "Connect Search Console": checks that the service account signs in, keeps
 * it encrypted and lists its sites. A list that fails (the API off) is saved
 * anyway and says why; the worker tries again every three hours.
 */
export async function connectSearchConsole(
  orgId: string,
  input: { serviceAccount: string; name?: string },
): Promise<SearchConsoleResult<{ id: string; sites: number; sitesError?: string }>> {
  const serviceAccount = input.serviceAccount.trim()
  const account = serviceAccountOf(serviceAccount)
  if (!account) return { ok: false, error: 'file' }
  const config = { serviceAccount }
  const check = await searchConsole.check(config, ctx())
  if (!check.signedIn) return { ok: false, error: 'key', message: check.message }
  const { db } = services()
  const connection = await createConnection(db, orgId, randomUUID(), {
    integration: searchConsole.id,
    name: input.name?.trim().slice(0, 80) || searchConsole.name,
    secrets: sealed(config),
    keyHint: account.clientEmail.slice(0, 200),
    webhookToken: randomBytes(16).toString('hex'),
  })
  const listed = await listSites(orgId, connection.id, config)
  return { ok: true, id: connection.id, ...listed }
}

/** "Change key": a new JSON key file, checked with Google before saving, then the sites again. */
export async function updateSearchConsole(
  orgId: string,
  id: string,
  input: { serviceAccount: string },
): Promise<SearchConsoleResult<{ sites: number; sitesError?: string }>> {
  const connection = await searchConsoleConnection(orgId, id)
  if (!connection) return { ok: false, error: 'notFound' }
  const serviceAccount = input.serviceAccount.trim()
  const account = serviceAccountOf(serviceAccount)
  if (!account) return { ok: false, error: 'file' }
  const config = { serviceAccount }
  const check = await searchConsole.check(config, ctx())
  if (!check.signedIn) return { ok: false, error: 'key', message: check.message }
  await updateConnection(services().db, orgId, id, {
    secrets: sealed(config),
    keyHint: account.clientEmail.slice(0, 200),
  })
  return { ok: true, ...(await listSites(orgId, id, config)) }
}

/** The Search Console sites of these products (only live ones). */
export async function productSites(orgId: string, projectIds: string[]) {
  const { db } = services()
  const accounts = new Set((await searchConsoleConnections(orgId)).map((c) => c.id))
  if (accounts.size === 0) return []
  return (await listProductApps(db, orgId, projectIds)).filter(
    (a) => accounts.has(a.connectionId) && !a.goneAt,
  )
}

/** Every site of an account, for the account page and the MCP. */
export async function accountSites(connectionId: string) {
  return listConnectionApps(services().db, connectionId)
}

export interface SearchConsoleView {
  /** Whether the organization connected Search Console at all. */
  connected: boolean
  /** Sites of these products. */
  sites: { id: string; name: string }[]
  summary: SearchSummary | null
}

/** What SEO shows from Search Console for these products: the last 28 days with numbers. */
export async function loadSearchConsole(
  orgId: string,
  projectIds: string[],
  days = 28,
): Promise<SearchConsoleView> {
  const connected = (await searchConsoleConnections(orgId)).length > 0
  if (!connected) return { connected, sites: [], summary: null }
  const sites = await productSites(orgId, projectIds)
  if (sites.length === 0) return { connected, sites: [], summary: null }
  const summary = await searchConsoleSummary(
    services().clickhouse,
    orgId,
    sites.map((s) => s.id),
    days,
  )
  return { connected, sites: sites.map((s) => ({ id: s.id, name: s.name })), summary }
}
