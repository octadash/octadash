import type { Db } from './client'

/**
 * How "Service went quiet" watches each service (migration 0045). Automatic
 * has no row: it follows the product's rule and the normal of each hour.
 */
export type ServiceWatchMode = 'auto' | 'off' | 'fixed'

export interface ServiceWatch {
  orgId: string
  projectId: string
  service: string
  mode: Exclude<ServiceWatchMode, 'auto'>
  /** For fixed: minutes without data before it opens. */
  minutes: number | null
}

/** The services watched other than automatically: of one product, or of every one (orgId null, for the worker). */
export async function listServiceWatches(
  db: Db,
  orgId: string | null,
  projectId?: string,
): Promise<ServiceWatch[]> {
  let query = db.selectFrom('service_watch').selectAll()
  if (orgId) query = query.where('org_id', '=', orgId)
  if (projectId) query = query.where('project_id', '=', projectId)
  const rows = await query.orderBy('service').execute()
  return rows.map((row) => ({
    orgId: row.org_id,
    projectId: row.project_id,
    service: row.service,
    mode: row.mode,
    minutes: row.minutes,
  }))
}

/**
 * Sets how one service of a product is watched. `auto` removes its own
 * setting; `fixed` needs minutes (1 to 1440). False when the product is not
 * the organization's.
 */
export async function setServiceWatch(
  db: Db,
  orgId: string,
  projectId: string,
  service: string,
  watch: { mode: ServiceWatchMode; minutes?: number | null },
): Promise<boolean> {
  const owned = await db
    .selectFrom('project')
    .select('id')
    .where('org_id', '=', orgId)
    .where('id', '=', projectId)
    .executeTakeFirst()
  if (!owned) return false
  const name = service.trim()
  if (name.length < 1 || name.length > 200)
    throw new Error('A service name has 1 to 200 characters.')
  if (watch.mode === 'auto') {
    await db
      .deleteFrom('service_watch')
      .where('project_id', '=', projectId)
      .where('service', '=', name)
      .execute()
    return true
  }
  const mode = watch.mode
  const minutes = mode === 'fixed' ? (watch.minutes ?? null) : null
  if (
    mode === 'fixed' &&
    (minutes === null || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440)
  )
    throw new Error('minutes must be a whole number from 1 to 1440.')
  await db
    .insertInto('service_watch')
    .values({ org_id: orgId, project_id: projectId, service: name, mode, minutes })
    .onConflict((oc) =>
      oc.columns(['project_id', 'service']).doUpdateSet({ mode, minutes, updated_at: new Date() }),
    )
    .execute()
  return true
}
