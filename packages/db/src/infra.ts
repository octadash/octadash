import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import type { Db } from './client'

/** A resource as the worker saves it after each read. */
export interface InfraResourceInput {
  id: string
  kind: string
  name: string
  group: string
  status: string
  state: string
  health: string
  stateSince: Date
  restarts: number
  lastRestartAt: Date | null
  lastRestartReason: string | null
  gaveUp: boolean
  url: string | null
  link: string | null
  deploying: string | null
  seenAt: Date
}

export interface InfraResourceRow {
  connectionId: string
  id: string
  orgId: string
  projectId: string | null
  kind: string
  name: string
  group: string
  status: string
  state: string
  health: string
  stateSince: Date
  restarts: number
  lastRestartAt: Date | null
  lastRestartReason: string | null
  gaveUp: boolean
  url: string | null
  link: string | null
  deploying: string | null
  seenAt: Date
  goneAt: Date | null
}

const COLUMNS = [
  'infra_resource.connection_id',
  'infra_resource.id',
  'infra_resource.org_id',
  'infra_resource.project_id',
  'infra_resource.kind',
  'infra_resource.name',
  'infra_resource.grp',
  'infra_resource.status',
  'infra_resource.state',
  'infra_resource.health',
  'infra_resource.state_since',
  'infra_resource.restarts',
  'infra_resource.last_restart_at',
  'infra_resource.last_restart_reason',
  'infra_resource.gave_up',
  'infra_resource.url',
  'infra_resource.link',
  'infra_resource.deploying',
  'infra_resource.seen_at',
  'infra_resource.gone_at',
] as const

type Raw = {
  connection_id: string
  id: string
  org_id: string
  project_id: string | null
  kind: string
  name: string
  grp: string
  status: string
  state: string
  health: string
  state_since: Date
  restarts: number
  last_restart_at: Date | null
  last_restart_reason: string | null
  gave_up: boolean
  url: string | null
  link: string | null
  deploying: string | null
  seen_at: Date
  gone_at: Date | null
}

const toRow = (r: Raw): InfraResourceRow => ({
  connectionId: r.connection_id,
  id: r.id,
  orgId: r.org_id,
  projectId: r.project_id,
  kind: r.kind,
  name: r.name,
  group: r.grp,
  status: r.status,
  state: r.state,
  health: r.health,
  stateSince: r.state_since,
  restarts: r.restarts,
  lastRestartAt: r.last_restart_at,
  lastRestartReason: r.last_restart_reason,
  gaveUp: r.gave_up,
  url: r.url,
  link: r.link,
  deploying: r.deploying,
  seenAt: r.seen_at,
  goneAt: r.gone_at,
})

/** Every resource a connection listed, gone ones included. */
export async function listConnectionResources(
  db: Db,
  connectionId: string,
): Promise<InfraResourceRow[]> {
  const rows = await db
    .selectFrom('infra_resource')
    .select(COLUMNS)
    .where('connection_id', '=', connectionId)
    .orderBy('grp')
    .orderBy('name')
    .execute()
  return rows.map(toRow)
}

/** Every resource of an organization the platforms still list, for Settings › Integrations. */
export async function listOrgInfra(db: Db, orgId: string): Promise<InfraResourceRow[]> {
  const rows = await db
    .selectFrom('infra_resource')
    .select(COLUMNS)
    .where('org_id', '=', orgId)
    .where('gone_at', 'is', null)
    .execute()
  return rows.map(toRow)
}

/** Saves what one read found. Never touches the product a person set. */
export async function saveInfraResources(
  db: Db,
  orgId: string,
  connectionId: string,
  resources: InfraResourceInput[],
) {
  if (resources.length === 0) return
  await db
    .insertInto('infra_resource')
    .values(
      resources.map((r) => ({
        connection_id: connectionId,
        id: r.id,
        org_id: orgId,
        kind: r.kind,
        name: r.name.slice(0, 200),
        grp: r.group.slice(0, 200),
        status: r.status.slice(0, 100),
        state: r.state,
        health: r.health,
        state_since: r.stateSince,
        restarts: r.restarts,
        last_restart_at: r.lastRestartAt,
        last_restart_reason: r.lastRestartReason?.slice(0, 100) ?? null,
        gave_up: r.gaveUp,
        url: r.url?.slice(0, 500) ?? null,
        link: r.link?.slice(0, 1000) ?? null,
        deploying: r.deploying,
        seen_at: r.seenAt,
        gone_at: null,
      })),
    )
    .onConflict((oc) =>
      oc.columns(['connection_id', 'id']).doUpdateSet((eb) => ({
        kind: eb.ref('excluded.kind'),
        name: eb.ref('excluded.name'),
        grp: eb.ref('excluded.grp'),
        status: eb.ref('excluded.status'),
        state: eb.ref('excluded.state'),
        health: eb.ref('excluded.health'),
        state_since: eb.ref('excluded.state_since'),
        restarts: eb.ref('excluded.restarts'),
        last_restart_at: eb.ref('excluded.last_restart_at'),
        last_restart_reason: eb.ref('excluded.last_restart_reason'),
        gave_up: eb.ref('excluded.gave_up'),
        url: eb.ref('excluded.url'),
        link: eb.ref('excluded.link'),
        deploying: eb.ref('excluded.deploying'),
        seen_at: eb.ref('excluded.seen_at'),
        gone_at: null,
      })),
    )
    .execute()
}

/** Resources the platform no longer lists: kept, with their history, marked gone. */
export async function markInfraGone(db: Db, connectionId: string, ids: string[], at: Date) {
  if (ids.length === 0) return
  await db
    .updateTable('infra_resource')
    .set({ gone_at: at, deploying: null })
    .where('connection_id', '=', connectionId)
    .where('id', 'in', ids)
    .where('gone_at', 'is', null)
    .execute()
}

export interface InfraEventInput {
  resourceId: string
  projectId: string | null
  kind: 'state' | 'restart' | 'deploy' | 'added' | 'removed'
  /** The deploy id, for a deploy. */
  key?: string
  at: Date
  data: Record<string, unknown>
}

/**
 * Keeps what changed. A deploy is one row per deploy id, updated as it
 * moves from queued to finished or failed.
 */
export async function addInfraEvents(
  db: Db,
  orgId: string,
  connectionId: string,
  events: InfraEventInput[],
) {
  const plain = events.filter((e) => e.kind !== 'deploy')
  if (plain.length > 0)
    await db
      .insertInto('infra_event')
      .values(
        plain.map((e) => ({
          id: uuidv7(e.at.getTime()),
          org_id: orgId,
          connection_id: connectionId,
          resource_id: e.resourceId,
          project_id: e.projectId,
          kind: e.kind,
          key: '',
          at: e.at,
          data: JSON.stringify(e.data),
        })),
      )
      .execute()
  for (const e of events.filter((e) => e.kind === 'deploy' && e.key)) {
    await db
      .insertInto('infra_event')
      .values({
        id: uuidv7(e.at.getTime()),
        org_id: orgId,
        connection_id: connectionId,
        resource_id: e.resourceId,
        project_id: e.projectId,
        kind: 'deploy',
        key: e.key ?? '',
        at: e.at,
        data: JSON.stringify(e.data),
      })
      .onConflict((oc) =>
        oc
          .columns(['connection_id', 'key'])
          .where('kind', '=', 'deploy')
          .doUpdateSet({ data: JSON.stringify(e.data) }),
      )
      .execute()
  }
}

/** The deploy ids a connection already keeps, to read only new ones. */
export async function knownDeploys(db: Db, connectionId: string, keys: string[]) {
  if (keys.length === 0) return new Map<string, string>()
  const rows = await db
    .selectFrom('infra_event')
    .select(['key', sql<string>`data->>'status'`.as('status')])
    .where('connection_id', '=', connectionId)
    .where('kind', '=', 'deploy')
    .where('key', 'in', keys)
    .execute()
  return new Map(rows.map((r) => [r.key, r.status]))
}

/** Restarts counted in a resource since a moment, for "Restarting". */
export async function restartsSince(db: Db, connectionId: string, resourceId: string, since: Date) {
  const row = await db
    .selectFrom('infra_event')
    .select(sql<number>`coalesce(sum((data->>'count')::int), 0)::int`.as('count'))
    .where('connection_id', '=', connectionId)
    .where('resource_id', '=', resourceId)
    .where('kind', '=', 'restart')
    .where('at', '>=', since)
    .executeTakeFirst()
  return row?.count ?? 0
}

/** "This is <product>'s": a person (or their AI app) says what a resource belongs to. */
export async function setInfraProduct(
  db: Db,
  orgId: string,
  connectionId: string,
  resourceIds: string[],
  projectId: string | null,
) {
  if (resourceIds.length === 0) return 0
  const result = await db
    .updateTable('infra_resource')
    .set({ project_id: projectId })
    .where('org_id', '=', orgId)
    .where('connection_id', '=', connectionId)
    .where('id', 'in', resourceIds)
    .executeTakeFirst()
  // History read before anyone said whose it was now shows on that product.
  if (projectId)
    await db
      .updateTable('infra_event')
      .set({ project_id: projectId })
      .where('org_id', '=', orgId)
      .where('connection_id', '=', connectionId)
      .where('resource_id', 'in', resourceIds)
      .where('project_id', 'is', null)
      .execute()
  return Number(result.numUpdatedRows)
}

export interface InfraDeployRow {
  id: string
  resourceId: string
  connectionId: string
  status: string
  commit: string
  message: string
  restartOnly: boolean
  rollback: boolean
  startedAt: Date
  finishedAt: Date | null
  link: string | null
}

const deployOf = (r: {
  key: string
  resource_id: string
  connection_id: string
  at: Date
  data: unknown
}): InfraDeployRow => {
  const d = (r.data ?? {}) as Record<string, unknown>
  const finished = typeof d.finishedAt === 'string' ? new Date(d.finishedAt) : null
  return {
    id: r.key,
    resourceId: r.resource_id,
    connectionId: r.connection_id,
    status: String(d.status ?? ''),
    commit: String(d.commit ?? ''),
    message: String(d.message ?? ''),
    restartOnly: d.restartOnly === true,
    rollback: d.rollback === true,
    startedAt: r.at,
    finishedAt: finished && !Number.isNaN(finished.getTime()) ? finished : null,
    link: typeof d.link === 'string' ? d.link : null,
  }
}

export interface ProductInfra extends InfraResourceRow {
  connectionName: string
  /** Its last deploy, when there is one. */
  lastDeploy: InfraDeployRow | null
  /** Restarts counted in the last 24 hours. */
  restartsDay: number
}

/**
 * What the products run on: their resources (gone ones left out) with the
 * last deploy of each and its restarts of the last day.
 */
export async function listProductInfra(
  db: Db,
  orgId: string,
  projectIds: string[],
  now = new Date(),
): Promise<ProductInfra[]> {
  if (projectIds.length === 0) return []
  const rows = await db
    .selectFrom('infra_resource')
    .innerJoin('connection', 'connection.id', 'infra_resource.connection_id')
    .select([...COLUMNS, 'connection.name as connection_name'])
    .where('infra_resource.org_id', '=', orgId)
    .where('infra_resource.project_id', 'in', projectIds)
    .where('infra_resource.gone_at', 'is', null)
    .orderBy('infra_resource.name')
    .execute()
  if (rows.length === 0) return []
  const ids = rows.map((r) => r.id)
  const [deploys, restarts] = await Promise.all([
    db
      .selectFrom('infra_event')
      .select(['key', 'resource_id', 'connection_id', 'at', 'data'])
      .distinctOn(['connection_id', 'resource_id'])
      .where('org_id', '=', orgId)
      .where('kind', '=', 'deploy')
      .where('resource_id', 'in', ids)
      .orderBy('connection_id')
      .orderBy('resource_id')
      .orderBy('at', 'desc')
      .execute(),
    db
      .selectFrom('infra_event')
      .select([
        'connection_id',
        'resource_id',
        sql<number>`coalesce(sum((data->>'count')::int), 0)::int`.as('count'),
      ])
      .where('org_id', '=', orgId)
      .where('kind', '=', 'restart')
      .where('resource_id', 'in', ids)
      .where('at', '>=', new Date(now.getTime() - 86_400_000))
      .groupBy(['connection_id', 'resource_id'])
      .execute(),
  ])
  const key = (c: string, r: string) => `${c}|${r}`
  const deployBy = new Map(deploys.map((d) => [key(d.connection_id, d.resource_id), deployOf(d)]))
  const restartBy = new Map(restarts.map((r) => [key(r.connection_id, r.resource_id), r.count]))
  return rows.map((r) => ({
    ...toRow(r),
    connectionName: r.connection_name,
    lastDeploy: deployBy.get(key(r.connection_id, r.id)) ?? null,
    restartsDay: restartBy.get(key(r.connection_id, r.id)) ?? 0,
  }))
}

export interface InfraEventRow {
  connectionId: string
  resourceId: string
  projectId: string | null
  kind: string
  at: Date
  data: Record<string, unknown>
}

/** What happened to the products' containers, newest first. */
export async function listInfraEvents(
  db: Db,
  orgId: string,
  projectIds: string[],
  since: Date,
  limit = 50,
): Promise<InfraEventRow[]> {
  if (projectIds.length === 0) return []
  const rows = await db
    .selectFrom('infra_event')
    .select(['connection_id', 'resource_id', 'project_id', 'kind', 'at', 'data'])
    .where('org_id', '=', orgId)
    .where('project_id', 'in', projectIds)
    .where('at', '>=', since)
    .orderBy('at', 'desc')
    .limit(limit)
    .execute()
  return rows.map((r) => ({
    connectionId: r.connection_id,
    resourceId: r.resource_id,
    projectId: r.project_id,
    kind: r.kind,
    at: r.at,
    data: (r.data ?? {}) as Record<string, unknown>,
  }))
}

/** The deploys of a product's resources since a moment, newest first. */
export async function listProductDeploys(
  db: Db,
  orgId: string,
  projectIds: string[],
  since: Date,
  limit = 20,
): Promise<InfraDeployRow[]> {
  if (projectIds.length === 0) return []
  const rows = await db
    .selectFrom('infra_event')
    .select(['key', 'resource_id', 'connection_id', 'at', 'data'])
    .where('org_id', '=', orgId)
    .where('kind', '=', 'deploy')
    .where('project_id', 'in', projectIds)
    .where('at', '>=', since)
    .orderBy('at', 'desc')
    .limit(limit)
    .execute()
  return rows.map(deployOf)
}
