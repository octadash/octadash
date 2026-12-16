import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import type { Db } from './client'

/**
 * Deploys of every kind in one shape: GitHub, Vercel, the API and sentry-cli
 * (table `deploy`) and Coolify (read with the containers, `infra_event`).
 * Charts mark them, the timeline lists them, and the alerts compare errors
 * before and after each one.
 */

export const DEPLOY_SOURCES = ['github', 'vercel', 'coolify', 'api', 'sentry'] as const
export type DeploySource = (typeof DEPLOY_SOURCES)[number]

export const DEPLOY_STATUSES = ['queued', 'running', 'finished', 'failed', 'cancelled'] as const
export type DeployStatus = (typeof DEPLOY_STATUSES)[number]

const ENDED: DeployStatus[] = ['finished', 'failed', 'cancelled']

export const isDeployStatus = (value: unknown): value is DeployStatus =>
  (DEPLOY_STATUSES as readonly unknown[]).includes(value)

/** Words that name an environment people do not use: previews, staging, tests. */
const NOT_LIVE =
  /\b(preview|previews|staging|stage|stg|dev|develop|development|test|testing|qa|sandbox|homolog|homologacao|homologação|hml|uat|demo|prerelease|beta|alpha)\b/i

/**
 * True when a deploy changed what people use. An environment nobody named,
 * or one whose name says nothing (production, prod, live, main, release), counts;
 * previews, staging, dev, test and the like do not. Coolify's "Project ›
 * environment" is read by its environment.
 */
export function isProductionEnvironment(environment: string): boolean {
  const name = environment.split('›').pop()?.trim() ?? ''
  return !NOT_LIVE.test(name.replace(/[-_]/g, ' '))
}

export interface DeployInput {
  orgId: string
  /** Set when the sender named the product (the API, sentry-cli); else the target's. */
  projectId: string | null
  connectionId: string | null
  source: Exclude<DeploySource, 'coolify'>
  target?: string
  /** The sender's id: the same id updates the same deploy. */
  key: string
  environment?: string
  status: DeployStatus
  version?: string
  commit?: string
  message?: string
  ref?: string
  author?: string
  url?: string | null
  startedAt: Date
  finishedAt?: Date | null
  data?: unknown
}

const clip = (value: string | undefined, max: number) => (value ?? '').trim().slice(0, max)

/**
 * Saves a deploy, or moves the one with the same key. An ended deploy does
 * not go back to running when a late "in progress" arrives after its end.
 */
export async function saveDeploy(db: Db, input: DeployInput) {
  const ended = ENDED.includes(input.status)
  const finishedAt = ended ? (input.finishedAt ?? new Date()) : null
  const row = await db
    .insertInto('deploy')
    .values({
      id: uuidv7(input.startedAt.getTime()),
      org_id: input.orgId,
      project_id: input.projectId,
      connection_id: input.connectionId,
      source: input.source,
      target: clip(input.target, 300),
      key: clip(input.key, 300),
      environment: clip(input.environment, 100),
      status: input.status,
      version: clip(input.version, 250),
      commit: clip(input.commit, 64),
      message: clip(input.message?.split('\n')[0], 300),
      ref: clip(input.ref, 250),
      author: clip(input.author, 100),
      url: input.url ? input.url.slice(0, 2000) : null,
      started_at: input.startedAt,
      finished_at: finishedAt,
      data: JSON.stringify(input.data ?? {}),
    })
    .onConflict((oc) =>
      oc.columns(['org_id', 'source', 'key']).doUpdateSet((eb) => {
        const keep = sql<boolean>`deploy.status in ('finished', 'failed', 'cancelled') and excluded.status in ('queued', 'running')`
        const pick = <T>(column: string) =>
          sql<T>`case when ${keep} then ${sql.ref(`deploy.${column}`)} else ${sql.ref(`excluded.${column}`)} end`
        return {
          status: pick<string>('status'),
          finished_at: pick<Date | null>('finished_at'),
          project_id: sql<string | null>`coalesce(deploy.project_id, excluded.project_id)`,
          environment: sql<string>`coalesce(nullif(excluded.environment, ''), deploy.environment)`,
          version: sql<string>`coalesce(nullif(excluded.version, ''), deploy.version)`,
          commit: sql<string>`coalesce(nullif(excluded.commit, ''), deploy.commit)`,
          message: sql<string>`coalesce(nullif(excluded.message, ''), deploy.message)`,
          ref: sql<string>`coalesce(nullif(excluded.ref, ''), deploy.ref)`,
          author: sql<string>`coalesce(nullif(excluded.author, ''), deploy.author)`,
          url: sql<string | null>`coalesce(excluded.url, deploy.url)`,
          started_at: sql<Date>`least(deploy.started_at, excluded.started_at)`,
          data: eb.ref('excluded.data'),
          updated_at: sql<Date>`now()`,
        }
      }),
    )
    .returning(['id', 'project_id', 'status', 'finished_at'])
    .executeTakeFirstOrThrow()
  return {
    id: row.id,
    projectId: row.project_id,
    status: row.status as DeployStatus,
    finishedAt: row.finished_at,
  }
}

/**
 * Notes a repository or project a connection sent, and returns the product
 * it belongs to (null until a person says).
 */
export async function noteDeployTarget(
  db: Db,
  input: {
    orgId: string
    connectionId: string
    target: string
    name: string
    link?: string | null
  },
): Promise<string | null> {
  const row = await db
    .insertInto('deploy_target')
    .values({
      connection_id: input.connectionId,
      target: clip(input.target, 300),
      org_id: input.orgId,
      project_id: null,
      name: clip(input.name, 300) || clip(input.target, 300),
      link: input.link ?? null,
    })
    .onConflict((oc) =>
      oc.columns(['connection_id', 'target']).doUpdateSet({
        name: (eb) => eb.ref('excluded.name'),
        link: sql`coalesce(excluded.link, deploy_target.link)`,
        seen_at: sql`now()`,
      }),
    )
    .returning(['project_id'])
    .executeTakeFirstOrThrow()
  return row.project_id
}

export interface DeployTargetRow {
  target: string
  name: string
  link: string | null
  projectId: string | null
  seenAt: Date
  /** Deploys it sent, and the last one. */
  deploys: number
  lastAt: Date | null
}

/** Every repository or project a connection sent, newest first. */
export async function listDeployTargets(db: Db, connectionId: string): Promise<DeployTargetRow[]> {
  const rows = await db
    .selectFrom('deploy_target')
    .select((eb) => [
      'deploy_target.target',
      'deploy_target.name',
      'deploy_target.link',
      'deploy_target.project_id',
      'deploy_target.seen_at',
      eb
        .selectFrom('deploy')
        .select(sql<number>`count(*)::int`.as('n'))
        .whereRef('deploy.connection_id', '=', 'deploy_target.connection_id')
        .whereRef('deploy.target', '=', 'deploy_target.target')
        .as('deploys'),
      eb
        .selectFrom('deploy')
        .select(sql<Date>`max(deploy.started_at)`.as('at'))
        .whereRef('deploy.connection_id', '=', 'deploy_target.connection_id')
        .whereRef('deploy.target', '=', 'deploy_target.target')
        .as('last_at'),
    ])
    .where('deploy_target.connection_id', '=', connectionId)
    .orderBy('deploy_target.seen_at', 'desc')
    .execute()
  return rows.map((r) => ({
    target: r.target,
    name: r.name,
    link: r.link,
    projectId: r.project_id,
    seenAt: r.seen_at,
    deploys: Number(r.deploys ?? 0),
    lastAt: r.last_at ?? null,
  }))
}

/** Every target of the organization's deploy connections, for the MCP. */
export async function listOrgDeployTargets(db: Db, orgId: string) {
  return db
    .selectFrom('deploy_target')
    .select(['connection_id', 'target', 'name', 'project_id', 'seen_at'])
    .where('org_id', '=', orgId)
    .orderBy('seen_at', 'desc')
    .execute()
}

/**
 * Gives a target its product (or none), and its deploys with it: the past
 * ones too, so the charts show them from the start.
 */
export async function setDeployTargetProduct(
  db: Db,
  orgId: string,
  connectionId: string,
  target: string,
  projectId: string | null,
) {
  return db.transaction().execute(async (trx) => {
    const updated = await trx
      .updateTable('deploy_target')
      .set({ project_id: projectId })
      .where('org_id', '=', orgId)
      .where('connection_id', '=', connectionId)
      .where('target', '=', target)
      .returning(['target'])
      .executeTakeFirst()
    if (!updated) return false
    await trx
      .updateTable('deploy')
      .set({ project_id: projectId, updated_at: new Date() })
      .where('org_id', '=', orgId)
      .where('connection_id', '=', connectionId)
      .where('target', '=', target)
      .execute()
    return true
  })
}

export interface DeployRow {
  /** Unique across sources: the row's id, or `coolify:<connection>:<deploy>`. */
  id: string
  orgId: string
  projectId: string
  source: DeploySource
  /** What was deployed: the repository, Vercel project or Coolify app. */
  name: string
  environment: string
  status: DeployStatus
  version: string
  commit: string
  message: string
  author: string
  /** The deploy's page where it was made. */
  url: string | null
  rollback: boolean
  startedAt: Date
  finishedAt: Date | null
}

/** When a deploy counts on a chart: when it went live, or when it began while it runs. */
export const deployAt = (d: Pick<DeployRow, 'startedAt' | 'finishedAt'>) =>
  d.finishedAt ?? d.startedAt

export interface DeployQuery {
  /** Every organization when null (the worker). */
  orgId: string | null
  /** Every product of the organization when null. */
  projectIds: string[] | null
  from: Date
  to: Date
  /** Only these; every status when left out. */
  statuses?: DeployStatus[]
  /** Read by when it went live (default) or by when it began. */
  by?: 'live' | 'started'
  limit?: number
}

/**
 * Deploys of products in a period, newest first, from every source. A
 * Coolify restart that built nothing is not a deploy and is left out.
 */
export async function listDeploys(db: Db, q: DeployQuery): Promise<DeployRow[]> {
  if (q.projectIds && q.projectIds.length === 0) return []
  const limit = Math.min(q.limit ?? 200, 1000)
  const live = (q.by ?? 'live') === 'live'
  let own = db
    .selectFrom('deploy')
    .selectAll('deploy')
    .select((eb) =>
      eb
        .selectFrom('deploy_target')
        .select('deploy_target.name')
        .whereRef('deploy_target.connection_id', '=', 'deploy.connection_id')
        .whereRef('deploy_target.target', '=', 'deploy.target')
        .as('target_name'),
    )
    .where('project_id', 'is not', null)
    .where(live ? sql`coalesce(finished_at, started_at)` : sql.ref('started_at'), '>=', q.from)
    .where(live ? sql`coalesce(finished_at, started_at)` : sql.ref('started_at'), '<', q.to)
    .orderBy(live ? sql`coalesce(finished_at, started_at)` : sql.ref('started_at'), 'desc')
    .limit(limit)
  if (q.orgId) own = own.where('org_id', '=', q.orgId)
  if (q.projectIds) own = own.where('project_id', 'in', q.projectIds)
  if (q.statuses) own = own.where('status', 'in', q.statuses)

  const finishedAt = sql<string | null>`infra_event.data->>'finishedAt'`
  const liveAt = sql`coalesce((infra_event.data->>'finishedAt')::timestamptz, infra_event.at)`
  let coolify = db
    .selectFrom('infra_event')
    .innerJoin('infra_resource', (join) =>
      join
        .onRef('infra_resource.connection_id', '=', 'infra_event.connection_id')
        .onRef('infra_resource.id', '=', 'infra_event.resource_id'),
    )
    .innerJoin('connection', 'connection.id', 'infra_event.connection_id')
    .select([
      'infra_event.key',
      'infra_event.org_id',
      'infra_event.project_id',
      'infra_event.connection_id',
      'infra_event.at',
      'infra_event.data',
      'infra_resource.name',
      'infra_resource.grp',
      'connection.integration',
      finishedAt.as('finished_at'),
    ])
    .where('infra_event.kind', '=', 'deploy')
    .where('infra_event.project_id', 'is not', null)
    .where(sql<boolean>`coalesce((infra_event.data->>'restartOnly')::boolean, false) = false`)
    .where(live ? liveAt : sql.ref('infra_event.at'), '>=', q.from)
    .where(live ? liveAt : sql.ref('infra_event.at'), '<', q.to)
    .orderBy(live ? liveAt : sql.ref('infra_event.at'), 'desc')
    .limit(limit)
  if (q.orgId) coolify = coolify.where('infra_event.org_id', '=', q.orgId)
  if (q.projectIds) coolify = coolify.where('infra_event.project_id', 'in', q.projectIds)
  if (q.statuses)
    coolify = coolify.where(sql<string>`infra_event.data->>'status'`, 'in', q.statuses)

  const [mine, platform] = await Promise.all([own.execute(), coolify.execute()])
  const rows: DeployRow[] = [
    ...mine.map((r) => ({
      id: r.id,
      orgId: r.org_id,
      projectId: r.project_id as string,
      source: r.source as DeploySource,
      name: r.target_name || r.target || r.version,
      environment: r.environment,
      status: (isDeployStatus(r.status) ? r.status : 'finished') as DeployStatus,
      version: r.version,
      commit: r.commit,
      message: r.message,
      author: r.author,
      url: r.url,
      rollback: false,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
    })),
    ...platform.map((r) => {
      const d = (r.data ?? {}) as Record<string, unknown>
      const finished = r.finished_at ? new Date(r.finished_at) : null
      const status = String(d.status ?? '')
      return {
        id: `coolify:${r.connection_id}:${r.key}`,
        orgId: r.org_id,
        projectId: r.project_id as string,
        source: 'coolify' as const,
        name: r.name,
        environment: r.grp,
        status: (isDeployStatus(status) ? status : 'running') as DeployStatus,
        version: '',
        commit: String(d.commit ?? ''),
        message: String(d.message ?? ''),
        author: '',
        url: typeof d.link === 'string' ? d.link : null,
        rollback: d.rollback === true,
        startedAt: r.at,
        finishedAt: finished && !Number.isNaN(finished.getTime()) ? finished : null,
      }
    }),
  ]
  const when = (d: DeployRow) => (live ? deployAt(d) : d.startedAt).getTime()
  return rows.sort((a, b) => when(b) - when(a)).slice(0, limit)
}

/** Finds one deploy of the organization by its id, from any source. */
export async function getDeploy(db: Db, orgId: string, id: string): Promise<DeployRow | null> {
  const day = 86_400_000
  if (/^[0-9a-f-]{36}$/.test(id)) {
    const row = await db
      .selectFrom('deploy')
      .select(['started_at', 'finished_at', 'project_id'])
      .where('org_id', '=', orgId)
      .where('id', '=', id)
      .executeTakeFirst()
    if (!row?.project_id) return null
    const at = row.finished_at ?? row.started_at
    const found = await listDeploys(db, {
      orgId,
      projectIds: [row.project_id],
      from: new Date(at.getTime() - 1),
      to: new Date(at.getTime() + 1),
      limit: 50,
    })
    return found.find((d) => d.id === id) ?? null
  }
  const match = /^coolify:([0-9a-f-]{36}):(.+)$/.exec(id)
  if (!match) return null
  const event = await db
    .selectFrom('infra_event')
    .select(['at', 'project_id'])
    .where('org_id', '=', orgId)
    .where('connection_id', '=', match[1] as string)
    .where('kind', '=', 'deploy')
    .where('key', '=', match[2] as string)
    .executeTakeFirst()
  if (!event?.project_id) return null
  const found = await listDeploys(db, {
    orgId,
    projectIds: [event.project_id],
    from: event.at,
    to: new Date(event.at.getTime() + 2 * day),
    by: 'started',
    limit: 1000,
  })
  return found.find((d) => d.id === id) ?? null
}

export { ENDED as DEPLOY_ENDED }

/** The last deploys a GitHub or Vercel connection sent, with or without a product. */
export async function listConnectionDeploys(db: Db, connectionId: string, limit = 10) {
  const rows = await db
    .selectFrom('deploy')
    .leftJoin('deploy_target', (join) =>
      join
        .onRef('deploy_target.connection_id', '=', 'deploy.connection_id')
        .onRef('deploy_target.target', '=', 'deploy.target'),
    )
    .select([
      'deploy.id',
      'deploy.project_id',
      'deploy.target',
      'deploy_target.name',
      'environment',
      'status',
      'version',
      'commit',
      'message',
      'url',
      'started_at',
    ])
    .where('deploy.connection_id', '=', connectionId)
    .orderBy('started_at', 'desc')
    .limit(Math.min(limit, 100))
    .execute()
  return rows.map((r) => ({
    id: r.id,
    projectId: r.project_id,
    name: r.name || r.target,
    environment: r.environment,
    status: r.status as DeployStatus,
    version: r.version,
    commit: r.commit,
    message: r.message,
    url: r.url,
    startedAt: r.started_at,
  }))
}
