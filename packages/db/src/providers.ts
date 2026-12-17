import type { Db } from './client'

/**
 * Providers a product depends on: the `status` monitors it owns plus the
 * ones of other products that list it as a user. One OpenAI monitor serves
 * every product that calls OpenAI, so a provider outage opens one signal, and
 * each of those products' emergencies says that the provider was down.
 */

/** Sets which other products use a provider monitor. The owner product is implied and skipped. */
export async function setMonitorUsers(
  db: Db,
  orgId: string,
  monitorId: string,
  projectIds: string[],
): Promise<string[]> {
  return db.transaction().execute(async (trx) => {
    const monitor = await trx
      .selectFrom('monitor')
      .select(['id', 'project_id', 'kind'])
      .where('org_id', '=', orgId)
      .where('id', '=', monitorId)
      .executeTakeFirst()
    if (!monitor) return []
    const wanted =
      monitor.kind === 'status'
        ? [...new Set(projectIds)].filter((id) => id !== monitor.project_id)
        : []
    const kept =
      wanted.length > 0
        ? (
            await trx
              .selectFrom('project')
              .select('id')
              .where('org_id', '=', orgId)
              .where('id', 'in', wanted)
              .execute()
          ).map((row) => row.id)
        : []
    await trx.deleteFrom('monitor_user').where('monitor_id', '=', monitor.id).execute()
    if (kept.length > 0) {
      await trx
        .insertInto('monitor_user')
        .values(
          kept.map((projectId) => ({
            monitor_id: monitor.id,
            project_id: projectId,
            org_id: orgId,
          })),
        )
        .execute()
    }
    return kept
  })
}

/** The other products using each of these monitors. */
export async function monitorUsers(
  db: Db,
  orgId: string,
  monitorIds: string[],
): Promise<Map<string, string[]>> {
  const users = new Map<string, string[]>()
  if (monitorIds.length === 0) return users
  const rows = await db
    .selectFrom('monitor_user')
    .select(['monitor_id', 'project_id'])
    .where('org_id', '=', orgId)
    .where('monitor_id', 'in', monitorIds)
    .execute()
  for (const row of rows)
    users.set(row.monitor_id, [...(users.get(row.monitor_id) ?? []), row.project_id])
  return users
}

/** Provider monitors of other products that this product uses. */
export function providersUsedBy(db: Db, orgId: string, projectId: string) {
  return db
    .selectFrom('monitor_user')
    .innerJoin('monitor', 'monitor.id', 'monitor_user.monitor_id')
    .innerJoin('project', 'project.id', 'monitor.project_id')
    .select([
      'monitor.id',
      'monitor.name',
      'monitor.url',
      'monitor.status',
      'monitor.status_since',
      'monitor.paused',
      'project.slug as project_slug',
      'project.name as project_name',
    ])
    .where('monitor_user.org_id', '=', orgId)
    .where('monitor_user.project_id', '=', projectId)
    .orderBy('monitor.name')
    .execute()
}

export interface ProviderOutage {
  /** The product it was read for. */
  projectId: string
  monitorId: string
  name: string
  startedAt: Date
  endedAt: Date | null
}

/**
 * Outages of the providers these products use that overlap [from, to]: the
 * provider monitors they own and the ones they are listed as users of.
 */
export async function providerOutages(
  db: Db,
  orgId: string,
  projectIds: string[],
  from: Date,
  to: Date,
): Promise<ProviderOutage[]> {
  if (projectIds.length === 0) return []
  const rows = await db
    .selectFrom('monitor_outage')
    .innerJoin('monitor', 'monitor.id', 'monitor_outage.monitor_id')
    .leftJoin('monitor_user', 'monitor_user.monitor_id', 'monitor.id')
    .select([
      'monitor.id as monitor_id',
      'monitor.name',
      'monitor.project_id as owner',
      'monitor_user.project_id as user',
      'monitor_outage.started_at',
      'monitor_outage.ended_at',
    ])
    .where('monitor.org_id', '=', orgId)
    .where('monitor.kind', '=', 'status')
    .where((eb) =>
      eb.or([
        eb('monitor.project_id', 'in', projectIds),
        eb('monitor_user.project_id', 'in', projectIds),
      ]),
    )
    .where('monitor_outage.started_at', '<=', to)
    .where((eb) =>
      eb.or([eb('monitor_outage.ended_at', 'is', null), eb('monitor_outage.ended_at', '>=', from)]),
    )
    .orderBy('monitor_outage.started_at')
    .execute()
  const seen = new Set<string>()
  const out: ProviderOutage[] = []
  for (const row of rows) {
    for (const projectId of [row.owner, row.user]) {
      if (!projectId || !projectIds.includes(projectId)) continue
      const key = `${projectId}:${row.monitor_id}:${row.started_at.getTime()}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        projectId,
        monitorId: row.monitor_id,
        name: row.name,
        startedAt: row.started_at,
        endedAt: row.ended_at,
      })
    }
  }
  return out
}

/** Names of the providers down right now for each of these products, across organizations (the worker). */
export async function providersDownNow(
  db: Db,
  projectIds: string[],
): Promise<Map<string, string[]>> {
  const down = new Map<string, string[]>()
  if (projectIds.length === 0) return down
  const rows = await db
    .selectFrom('monitor')
    .leftJoin('monitor_user', 'monitor_user.monitor_id', 'monitor.id')
    .select(['monitor.name', 'monitor.project_id as owner', 'monitor_user.project_id as user'])
    .where('monitor.kind', '=', 'status')
    .where('monitor.status', '=', 'down')
    .where('monitor.paused', '=', false)
    .where((eb) =>
      eb.or([
        eb('monitor.project_id', 'in', projectIds),
        eb('monitor_user.project_id', 'in', projectIds),
      ]),
    )
    .orderBy('monitor.name')
    .execute()
  for (const row of rows) {
    for (const projectId of [row.owner, row.user]) {
      if (!projectId || !projectIds.includes(projectId)) continue
      const names = down.get(projectId) ?? []
      if (!names.includes(row.name)) down.set(projectId, [...names, row.name])
    }
  }
  return down
}
