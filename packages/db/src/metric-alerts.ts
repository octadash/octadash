import { uuidv7 } from '@octadash/core'
import type { Db } from './client'
import { filtersOf, MAX_FILTERS } from './event-alert-rules'
import {
  METRIC_AGGS,
  type MetricAgg,
  type MetricAlert,
  type MetricAlertInput,
} from './metric-rules'
import type { AlertLevel } from './schema'

export * from './metric-rules'

type Row = {
  id: string
  org_id: string
  project_id: string | null
  name: string
  metric: string
  filters: unknown
  agg: string
  group_by: string | null
  comparison: 'above' | 'below'
  threshold: number
  window_minutes: number
  level: AlertLevel
  enabled: boolean
  enabled_since: Date
}

const toAlert = (row: Row): MetricAlert => ({
  id: row.id,
  orgId: row.org_id,
  projectId: row.project_id,
  name: row.name,
  metric: row.metric,
  filters: filtersOf(row.filters),
  agg: (METRIC_AGGS as readonly string[]).includes(row.agg) ? (row.agg as MetricAgg) : 'avg',
  groupBy: row.group_by,
  comparison: row.comparison === 'below' ? 'below' : 'above',
  threshold: Number(row.threshold),
  windowMinutes: row.window_minutes,
  level: row.level === 'signal' ? 'signal' : 'emergency',
  enabled: row.enabled,
  enabledSince: row.enabled_since,
})

/**
 * An organization's metric alerts by name; with `projectId`, those that watch
 * it. With orgId null, every enabled alert, for the worker.
 */
export async function listMetricAlerts(
  db: Db,
  orgId: string | null,
  projectId?: string,
): Promise<MetricAlert[]> {
  let query = db.selectFrom('metric_alert').selectAll()
  query = orgId ? query.where('org_id', '=', orgId) : query.where('enabled', '=', true)
  if (projectId)
    query = query.where((eb) =>
      eb.or([eb('project_id', 'is', null), eb('project_id', '=', projectId)]),
    )
  const rows = await query.orderBy('name').execute()
  return rows.map((row) => toAlert(row as Row))
}

/** Creates an alert, or changes one with `id`. Saving starts its window again from now. */
export async function saveMetricAlert(
  db: Db,
  orgId: string,
  input: MetricAlertInput,
  userId: string | null,
  id?: string,
  at = new Date(),
): Promise<string | null> {
  const values = {
    project_id: input.projectId,
    name: input.name.trim().slice(0, 80),
    metric: input.metric,
    filters: JSON.stringify(input.filters.slice(0, MAX_FILTERS)),
    agg: input.agg,
    group_by: input.groupBy,
    comparison: input.comparison,
    threshold: input.threshold,
    window_minutes: input.windowMinutes,
    level: input.level,
    enabled: input.enabled,
    enabled_since: at,
    updated_at: at,
  }
  if (id) {
    const updated = await db
      .updateTable('metric_alert')
      .set(values)
      .where('org_id', '=', orgId)
      .where('id', '=', id)
      .executeTakeFirst()
    return Number(updated.numUpdatedRows) > 0 ? id : null
  }
  const newId = uuidv7()
  await db
    .insertInto('metric_alert')
    .values({ id: newId, org_id: orgId, created_by: userId, ...values })
    .execute()
  return newId
}

export async function deleteMetricAlert(db: Db, orgId: string, id: string) {
  const deleted = await db
    .deleteFrom('metric_alert')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return Number(deleted.numDeletedRows) > 0
}
