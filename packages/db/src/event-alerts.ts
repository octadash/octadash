import { uuidv7 } from '@octadash/core'
import type { Db } from './client'
import {
  type Comparison,
  type EventAlert,
  type EventAlertInput,
  filtersOf,
  MAX_FILTERS,
  type Measure,
} from './event-alert-rules'
import type { AlertLevel } from './schema'
import { segmentRuleOf } from './segments'

export * from './event-alert-rules'

type Row = {
  id: string
  org_id: string
  project_id: string | null
  name: string
  event: string
  filters: unknown
  measure: Measure
  measure_property: string | null
  comparison: Comparison
  threshold: number
  window_minutes: number
  level: AlertLevel
  enabled: boolean
  enabled_since: Date
  segment_id: string | null
  segment_project: string | null
  segment_rule: unknown
}

const toAlert = (row: Row): EventAlert => ({
  id: row.id,
  orgId: row.org_id,
  projectId: row.project_id,
  name: row.name,
  event: row.event,
  filters: filtersOf(row.filters),
  measure: row.measure === 'sum' ? 'sum' : 'count',
  measureProperty: row.measure_property,
  comparison: row.comparison === 'fewer_than' ? 'fewer_than' : 'at_least',
  threshold: Number(row.threshold),
  windowMinutes: row.window_minutes,
  level: row.level === 'signal' ? 'signal' : 'emergency',
  enabled: row.enabled,
  enabledSince: row.enabled_since,
  segmentId: row.segment_id,
  segment: segmentOf(row),
})

const segmentOf = (row: Row) => {
  const rule = row.segment_project ? segmentRuleOf(row.segment_rule) : null
  return rule && row.segment_project ? { ...rule, projectId: row.segment_project } : null
}

/**
 * An organization's event alerts by name; with `projectId`, the ones that
 * watch that product (its own and those for every product). With orgId null,
 * every enabled alert of every organization, for the worker.
 */
export async function listEventAlerts(
  db: Db,
  orgId: string | null,
  projectId?: string,
): Promise<EventAlert[]> {
  let query = db
    .selectFrom('event_alert')
    .leftJoin('segment', 'segment.id', 'event_alert.segment_id')
    .selectAll('event_alert')
    .select(['segment.project_id as segment_project', 'segment.rule as segment_rule'])
  query = orgId
    ? query.where('event_alert.org_id', '=', orgId)
    : query.where('event_alert.enabled', '=', true)
  if (projectId)
    query = query.where((eb) =>
      eb.or([
        eb('event_alert.project_id', 'is', null),
        eb('event_alert.project_id', '=', projectId),
      ]),
    )
  const rows = await query.orderBy('event_alert.name').execute()
  return rows.map((row) => toAlert(row as Row))
}

/**
 * Creates an alert, or changes one with `id`. A change, or turning it on,
 * starts its clock again: "fewer than" waits one whole window before it can
 * fire, so a new alert does not open an emergency on the empty minutes
 * before it existed.
 */
export async function saveEventAlert(
  db: Db,
  orgId: string,
  input: EventAlertInput,
  userId: string | null,
  id?: string,
  at = new Date(),
): Promise<string | null> {
  const values = {
    project_id: input.projectId,
    name: input.name.trim().slice(0, 80),
    event: input.event,
    filters: JSON.stringify(input.filters.slice(0, MAX_FILTERS)),
    measure: input.measure,
    measure_property: input.measure === 'sum' ? input.measureProperty : null,
    // A segment belongs to one product: an alert for every product has none.
    segment_id: input.projectId ? (input.segmentId ?? null) : null,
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
      .updateTable('event_alert')
      .set(values)
      .where('org_id', '=', orgId)
      .where('id', '=', id)
      .executeTakeFirst()
    return Number(updated.numUpdatedRows) > 0 ? id : null
  }
  const newId = uuidv7()
  await db
    .insertInto('event_alert')
    .values({ id: newId, org_id: orgId, created_by: userId, ...values })
    .execute()
  return newId
}

export async function deleteEventAlert(db: Db, orgId: string, id: string) {
  const deleted = await db
    .deleteFrom('event_alert')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return Number(deleted.numDeletedRows) > 0
}
