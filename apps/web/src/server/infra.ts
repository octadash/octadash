import { randomBytes, randomUUID } from 'node:crypto'
import { decryptSecret, encryptSecret } from '@octadash/core'
import {
  createConnection,
  deleteConnection,
  getConnection,
  type InfraResourceRow,
  listConnectionResources,
  listOpenIncidentKeys,
  listProjects,
  markConnection,
  resolveIncident,
  setInfraProduct,
  updateConnection,
} from '@octadash/db'
import { coolifyBase, type InfraPlatform, infraPlatform } from '@octadash/integrations'
import { assertPublicUrl, BlockedAddressError } from '@octadash/uptime/net'
import { services } from './context'

export type InfraError = 'platform' | 'url' | 'blocked' | 'noKey' | 'key' | 'notFound' | 'product'

export type InfraResult<T = object> =
  | ({ ok: true } & T)
  | { ok: false; error: InfraError; message?: string }

/** What each failure means, for a person or an AI app. */
export const INFRA_ERRORS: Record<InfraError, string> = {
  platform: 'Only Coolify can be connected for now.',
  url: 'Give the full address of the platform, such as https://coolify.example.com.',
  blocked: 'That address is on a private network, which this install does not reach.',
  noKey: 'The API token is missing.',
  key: 'The platform refused the token, or could not be read at that address.',
  notFound: 'No such connection or resource.',
  product: 'No such product.',
}

async function checked(
  platform: InfraPlatform,
  rawUrl: string,
  key: string,
): Promise<InfraResult<{ url: string; message?: string }>> {
  const { env } = services()
  let parsed: URL
  try {
    parsed = new URL(coolifyBase(rawUrl))
  } catch {
    return { ok: false, error: 'url' }
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    return { ok: false, error: 'url' }
  try {
    await assertPublicUrl(parsed, env.OCTADASH_UPTIME_ALLOW_PRIVATE)
  } catch (error) {
    if (error instanceof BlockedAddressError) return { ok: false, error: 'blocked' }
    return { ok: false, error: 'url', message: (error as Error).message }
  }
  if (!key) return { ok: false, error: 'noKey' }
  const url = parsed.toString().replace(/\/+$/, '')
  const result = await platform.check({ url, key }, { fetch, signal: AbortSignal.timeout(15_000) })
  if (!result.ok) return { ok: false, error: 'key', message: result.message }
  return { ok: true, url, message: result.message }
}

/**
 * "Connect Coolify": checks the address and the token, then keeps both
 * encrypted. The worker reads it within a minute.
 */
export async function connectInfra(
  orgId: string,
  input: { platform: string; url: string; key: string; name?: string },
): Promise<InfraResult<{ id: string; message?: string }>> {
  const platform = infraPlatform(input.platform)
  if (!platform) return { ok: false, error: 'platform' }
  const key = input.key.trim()
  const check = await checked(platform, input.url, key)
  if (!check.ok) return check
  const { db, env } = services()
  const connection = await createConnection(db, orgId, randomUUID(), {
    integration: platform.id,
    name: input.name?.trim().slice(0, 80) || `${platform.name} · ${new URL(check.url).host}`,
    secrets: JSON.stringify({
      url: encryptSecret(check.url, env.OCTADASH_SECRET),
      key: encryptSecret(key, env.OCTADASH_SECRET),
    }),
    keyHint: key.slice(-4),
    webhookToken: randomBytes(16).toString('hex'),
  })
  await markConnection(db, connection.id, { status: 'importing' })
  return { ok: true, id: connection.id, message: check.message }
}

/** A platform connection of the organization, or null. */
export async function infraConnection(orgId: string, id: string) {
  const connection = await getConnection(services().db, orgId, id)
  return connection && infraPlatform(connection.integration) ? connection : null
}

/** The address a connection reads, for its page. */
export function infraUrl(row: { secrets: string }): string {
  const stored = JSON.parse(row.secrets) as Record<string, string>
  try {
    return stored.url ? decryptSecret(stored.url, services().env.OCTADASH_SECRET) : ''
  } catch {
    return ''
  }
}

/** "Change token": a new token (and address), checked first. */
export async function updateInfraKey(
  orgId: string,
  id: string,
  input: { url?: string; key: string },
): Promise<InfraResult> {
  const connection = await infraConnection(orgId, id)
  const platform = connection ? infraPlatform(connection.integration) : undefined
  if (!connection || !platform) return { ok: false, error: 'notFound' }
  const key = input.key.trim()
  const check = await checked(platform, input.url?.trim() || infraUrl(connection), key)
  if (!check.ok) return check
  const { db, env } = services()
  await updateConnection(db, orgId, id, {
    secrets: JSON.stringify({
      url: encryptSecret(check.url, env.OCTADASH_SECRET),
      key: encryptSecret(key, env.OCTADASH_SECRET),
    }),
    keyHint: key.slice(-4),
  })
  await markConnection(db, id, { status: 'ok', lastError: null })
  return { ok: true }
}

/**
 * "This is <product>'s": what each resource belongs to. Null product: no one's,
 * so nothing about it opens an emergency.
 */
export async function setResourcesProduct(
  orgId: string,
  connectionId: string,
  resourceIds: string[],
  product: string | null,
): Promise<InfraResult<{ changed: number }>> {
  const { db } = services()
  const connection = await infraConnection(orgId, connectionId)
  if (!connection) return { ok: false, error: 'notFound' }
  let projectId: string | null = null
  if (product) {
    const wanted = product.trim().toLowerCase()
    const found = (await listProjects(db, orgId)).find(
      (p) => p.id === product || p.slug === wanted || p.name.toLowerCase() === wanted,
    )
    if (!found) return { ok: false, error: 'product' }
    projectId = found.id
  }
  const known = new Set((await listConnectionResources(db, connectionId)).map((r) => r.id))
  const ids = resourceIds.filter((id) => known.has(id))
  if (ids.length === 0) return { ok: false, error: 'notFound' }
  const changed = await setInfraProduct(db, orgId, connectionId, ids, projectId)
  return { ok: true, changed }
}

/** "Remove": the connection, its resources and their history; its open emergencies close silently. */
export async function removeInfra(orgId: string, id: string): Promise<InfraResult> {
  const { db } = services()
  const connection = await infraConnection(orgId, id)
  if (!connection) return { ok: false, error: 'notFound' }
  const prefix = `infra:${id}:`
  const at = new Date()
  for (const kind of ['container_down', 'container_restarting', 'deploy_failed'] as const)
    for (const open of await listOpenIncidentKeys(db, kind))
      if (open.dedupe_key.startsWith(prefix))
        await resolveIncident(db, open.dedupe_key, at, { silent: true })
  await deleteConnection(db, orgId, id)
  return { ok: true }
}

/** Resources grouped as the platform groups them (its project and environment). */
export function byGroup(resources: InfraResourceRow[]) {
  const groups = new Map<string, InfraResourceRow[]>()
  for (const r of resources) {
    const list = groups.get(r.group) ?? []
    list.push(r)
    groups.set(r.group, list)
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))
    .map(([group, items]) => ({ group, items }))
}
