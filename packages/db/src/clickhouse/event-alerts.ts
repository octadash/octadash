import type { ClickHouseClient } from '@clickhouse/client'
import type { EventAlert, EventFilter } from '../event-alerts'
import { ISO_TIMES } from './buckets'
import { toClickHouseTime } from './events'
import { IN_SEGMENT, segmentParams } from './segments'

/** A property read as a number, whether the app sent 5 or "5". */
const number = (key: string) =>
  `coalesce(toFloat64OrNull(JSONExtractRaw(properties, {${key}:String})), toFloat64OrNull(JSONExtractString(properties, {${key}:String})))`

/**
 * The filters as SQL over `properties`, with their values as parameters.
 * "is" matches the text or the raw JSON, so `ok = true` and `count = 3` match
 * what the app sent as a boolean or a number.
 */
export function filterSql(filters: EventFilter[]): {
  sql: string
  params: Record<string, string | number>
} {
  const parts: string[] = []
  const params: Record<string, string | number> = {}
  filters.forEach((f, i) => {
    const k = `k${i}`
    const v = `v${i}`
    params[k] = f.property
    const is = `(JSONExtractString(properties, {${k}:String}) = {${v}:String} OR JSONExtractRaw(properties, {${k}:String}) = {${v}:String})`
    switch (f.op) {
      case 'is':
        params[v] = f.value
        parts.push(is)
        break
      case 'is_not':
        params[v] = f.value
        parts.push(`NOT ${is}`)
        break
      case 'contains':
        params[v] = f.value
        parts.push(
          `positionCaseInsensitive(JSONExtractString(properties, {${k}:String}), {${v}:String}) > 0`,
        )
        break
      case 'exists':
        parts.push(`JSONHas(properties, {${k}:String})`)
        break
      case 'missing':
        parts.push(`NOT JSONHas(properties, {${k}:String})`)
        break
      case 'gt':
      case 'lt':
        params[v] = Number(f.value)
        parts.push(`${number(k)} ${f.op === 'gt' ? '>' : '<'} {${v}:Float64}`)
        break
    }
  })
  return { sql: parts.length > 0 ? parts.map((p) => `AND ${p}`).join(' ') : '', params }
}

export interface EventAlertValue {
  projectId: string
  /** The count of matching events, or the sum of the property. */
  value: number
  count: number
  last: Date
}

/** What each product sent of the alert's event, filtered, in [from, to). People only, no bots. */
export async function eventAlertValues(
  client: ClickHouseClient,
  alert: Pick<
    EventAlert,
    'orgId' | 'event' | 'filters' | 'measure' | 'measureProperty' | 'segment'
  >,
  projectIds: string[],
  from: Date,
  to: Date,
): Promise<EventAlertValue[]> {
  if (projectIds.length === 0) return []
  const filters = filterSql(alert.filters)
  const sum = alert.measure === 'sum' && alert.measureProperty
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, count() AS count, max(timestamp) AS last,
        ${sum ? `sum(ifNull(${number('measure')}, 0))` : 'count()'} AS value
      FROM events
      WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
        AND event = {event:String} AND is_bot = 0
        AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}
        ${filters.sql}
        AND ${IN_SEGMENT}
      GROUP BY project_id`,
    query_params: {
      org: alert.orgId,
      projects: projectIds,
      event: alert.event,
      from: toClickHouseTime(from),
      to: toClickHouseTime(to),
      ...(sum ? { measure: alert.measureProperty } : {}),
      ...filters.params,
      ...segmentParams(alert.segment, to),
    },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ project: string; count: string; last: string; value: number }>()
  return rows.map((r) => ({
    projectId: r.project,
    value: Number(r.value),
    count: Number(r.count),
    last: new Date(r.last),
  }))
}

/** The products that sent the event (any properties) since `since`. */
export async function productsWithEvent(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  event: string,
  since: Date,
): Promise<string[]> {
  if (projectIds.length === 0) return []
  const result = await client.query({
    query: `SELECT DISTINCT toString(project_id) AS project FROM events
      WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
        AND event = {event:String} AND timestamp >= {since:DateTime64(3, 'UTC')}`,
    query_params: { org: orgId, projects: projectIds, event, since: toClickHouseTime(since) },
    format: 'JSONEachRow',
  })
  return (await result.json<{ project: string }>()).map((r) => r.project)
}
