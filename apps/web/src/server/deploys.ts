import { randomBytes, randomUUID } from 'node:crypto'
import { decryptSecret, encryptSecret } from '@octadash/core'
import {
  createConnection,
  DEPLOY_HISTORY_MS,
  type DeployRow,
  type DeployStatus,
  deleteConnection,
  deployAt,
  deployHealth,
  getConnection,
  getOrganizationSettings,
  isProductionEnvironment,
  listDeploys,
  listDeployTargets,
  listIncidentsBetween,
  listProjects,
  markConnection,
  setDeployTargetProduct,
  updateConnection,
} from '@octadash/db'
import { type DeployPlatform, deployPlatform } from '@octadash/integrations'
import { services } from './context'

/**
 * Deploys from GitHub and Vercel (a signed webhook per organization
 * connection), from a CI through the API, from sentry-cli and from Coolify,
 * read the same way for the charts, the timeline and the emergencies.
 */

export type DeployError = 'platform' | 'notFound' | 'product' | 'secret' | 'target'

export type DeployResult<T = object> = ({ ok: true } & T) | { ok: false; error: DeployError }

/** What each failure means, for a person or an AI app. */
export const DEPLOY_ERRORS: Record<DeployError, string> = {
  platform: 'Only GitHub and Vercel send deploys by webhook.',
  notFound: 'No such connection.',
  product: 'No such product.',
  secret:
    'Paste the whole secret Vercel showed when the webhook was made (at least 16 characters).',
  target:
    'No such repository or project on this connection yet: it shows up with its first webhook.',
}

/** The webhook address of a connection: /hooks/deploys/<platform>/<token>. */
export function deployHookUrl(connection: { integration: string; webhook_token: string }) {
  const base = services().env.OCTADASH_URL.replace(/\/$/, '')
  return `${base}/hooks/deploys/${connection.integration}/${connection.webhook_token}`
}

/** The signing secret, decrypted; '' when none is kept yet (Vercel before it is pasted). */
export function deploySecret(row: { secrets: string }): string {
  const stored = JSON.parse(row.secrets || '{}') as Record<string, string>
  try {
    return stored.webhookSecret
      ? decryptSecret(stored.webhookSecret, services().env.OCTADASH_SECRET)
      : ''
  } catch {
    return ''
  }
}

/** A deploy connection (GitHub, Vercel) of the organization, or null. */
export async function deployConnection(orgId: string, id: string) {
  const connection = await getConnection(services().db, orgId, id)
  return connection && deployPlatform(connection.integration) ? connection : null
}

/**
 * "Connect GitHub" / "Connect Vercel": makes the webhook address. GitHub
 * gets the secret Octadash makes; Vercel's own secret is pasted later.
 */
export async function connectDeploys(
  orgId: string,
  input: { platform: string; name?: string },
): Promise<DeployResult<{ id: string }>> {
  const platform = deployPlatform(input.platform)
  if (!platform) return { ok: false, error: 'platform' }
  const { db, env } = services()
  const secret = platform.secretBy === 'octadash' ? randomBytes(24).toString('base64url') : ''
  const connection = await createConnection(db, orgId, randomUUID(), {
    integration: platform.id,
    name: input.name?.trim().slice(0, 80) || platform.name,
    secrets: JSON.stringify(
      secret ? { webhookSecret: encryptSecret(secret, env.OCTADASH_SECRET) } : {},
    ),
    keyHint: secret.slice(-4),
    webhookToken: randomBytes(16).toString('hex'),
  })
  await markConnection(db, connection.id, { status: 'importing' })
  return { ok: true, id: connection.id }
}

/** "Paste Vercel's secret". */
export async function setDeploySecret(
  orgId: string,
  id: string,
  secret: string,
): Promise<DeployResult> {
  const connection = await deployConnection(orgId, id)
  if (!connection) return { ok: false, error: 'notFound' }
  const value = secret.trim()
  if (value.length < 16 || value.length > 200 || /\s/.test(value))
    return { ok: false, error: 'secret' }
  const { db, env } = services()
  await updateConnection(db, orgId, id, {
    secrets: JSON.stringify({ webhookSecret: encryptSecret(value, env.OCTADASH_SECRET) }),
    keyHint: value.slice(-4),
  })
  return { ok: true }
}

/** A product of the organization by id, slug or name. */
async function findProduct(orgId: string, product: string) {
  const wanted = product.trim().toLowerCase()
  return (await listProjects(services().db, orgId)).find(
    (p) => p.id === product || p.slug === wanted || p.name.toLowerCase() === wanted,
  )
}

/** "This is <product>'s": a repository or project and every deploy it sent. */
export async function setTargetsProduct(
  orgId: string,
  connectionId: string,
  targets: string[],
  product: string | null,
): Promise<DeployResult<{ changed: number }>> {
  const connection = await deployConnection(orgId, connectionId)
  if (!connection) return { ok: false, error: 'notFound' }
  let projectId: string | null = null
  if (product) {
    const found = await findProduct(orgId, product)
    if (!found) return { ok: false, error: 'product' }
    projectId = found.id
  }
  const { db } = services()
  let changed = 0
  for (const target of targets)
    if (await setDeployTargetProduct(db, orgId, connectionId, target, projectId)) changed++
  if (changed === 0) return { ok: false, error: 'target' }
  return { ok: true, changed }
}

/** "Remove": the connection, its targets and the deploys it brought. */
export async function removeDeploys(orgId: string, id: string): Promise<DeployResult> {
  const connection = await deployConnection(orgId, id)
  if (!connection) return { ok: false, error: 'notFound' }
  await deleteConnection(services().db, orgId, id)
  return { ok: true }
}

export async function connectionTargets(connectionId: string) {
  return listDeployTargets(services().db, connectionId)
}

export function platformOf(connection: { integration: string }): DeployPlatform | undefined {
  return deployPlatform(connection.integration)
}

/** A mark on a chart: when a production deploy went live. */
export interface DeployMark {
  at: Date
  /** "shop v2.3.0", "api abc1234". */
  label: string
  product: string
}

/** Short words for one deploy: its version, else its commit. */
export function deployWords(d: Pick<DeployRow, 'version' | 'commit' | 'name'>) {
  return d.version || d.commit.slice(0, 7) || d.name
}

/**
 * Production deploys that went live in a period, for the charts. Previews,
 * staging and failed builds changed nothing people use, so they are left out.
 */
export async function deployMarks(
  orgId: string,
  products: { id: string; name: string }[],
  from: Date,
  to: Date,
  options: { withProduct?: boolean } = {},
): Promise<{ deploys: DeployRow[]; marks: DeployMark[] }> {
  if (products.length === 0) return { deploys: [], marks: [] }
  const nameOf = new Map(products.map((p) => [p.id, p.name]))
  const deploys = await listDeploys(services().db, {
    orgId,
    projectIds: products.map((p) => p.id),
    from,
    to,
    statuses: ['finished'],
    limit: 300,
  }).catch(() => [] as DeployRow[])
  const live = deploys.filter((d) => isProductionEnvironment(d.environment))
  return {
    deploys: live,
    marks: live.map((d) => {
      const product = nameOf.get(d.projectId) ?? ''
      const words = deployWords(d)
      return {
        at: deployAt(d),
        label: options.withProduct && product ? `${product} ${words}` : words,
        product,
      }
    }),
  }
}

/** A deploy for a person or an AI app, as the MCP and the API answer it. */
export function deployOut(d: DeployRow, slugOf: Map<string, string>) {
  return {
    id: d.id,
    product: slugOf.get(d.projectId) ?? null,
    source: d.source,
    name: d.name,
    environment: d.environment,
    production: isProductionEnvironment(d.environment),
    status: d.status,
    version: d.version || null,
    commit: d.commit || null,
    message: d.message || null,
    author: d.author || null,
    url: d.url,
    rollback: d.rollback,
    startedAt: d.startedAt.toISOString(),
    finishedAt: d.finishedAt?.toISOString() ?? null,
  }
}

export const API_STATUSES: DeployStatus[] = ['queued', 'running', 'finished', 'failed', 'cancelled']

/** The periods the deploy health page offers, in days. */
export const DEPLOY_HEALTH_DAYS = [7, 30, 90] as const

/**
 * Deploy health of the products in view over the last `days`: deploys per
 * week, failures, time until a deploy worked, rollbacks and deploys followed by
 * an emergency. History before the period is read so a rollback to an older
 * version and a failure fixed later are seen.
 */
export async function loadDeployHealth(
  orgId: string,
  projectIds: string[] | null,
  days: number,
  now = new Date(),
) {
  const { db } = services()
  const to = now
  const from = new Date(to.getTime() - days * 86_400_000)
  const [deploys, incidents, projects, settings] = await Promise.all([
    listDeploys(db, {
      orgId,
      projectIds,
      from: new Date(from.getTime() - DEPLOY_HISTORY_MS),
      to: new Date(to.getTime() + 60_000),
      limit: 1000,
    }),
    listIncidentsBetween(db, orgId, projectIds, from, to),
    listProjects(db, orgId),
    getOrganizationSettings(db, orgId),
  ])
  const products = deployHealth(
    deploys,
    incidents.map((i) => ({
      id: i.id,
      projectId: i.project_id,
      kind: i.kind,
      level: i.level,
      startedAt: i.started_at,
    })),
    { from, to },
  )
  const byId = new Map(projects.map((p) => [p.id, p]))
  return {
    from,
    to,
    days,
    timeZone: settings.timeZone,
    products: products.flatMap((p) => {
      const project = byId.get(p.projectId)
      return project ? [{ ...p, name: project.name, slug: project.slug }] : []
    }),
  }
}
