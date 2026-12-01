import type { ClickHouseClient } from '@clickhouse/client'
import { ISO_TIMES } from './buckets'
import { toClickHouseTime } from './events'

export interface ServiceKey {
  orgId: string
  projectId: string
  service: string
}

export interface ServiceNormal extends ServiceKey {
  /**
   * Minutes with data per hour at this time of day: the hour around this
   * moment on each of the last 7 days, averaged. A worker exporting metrics
   * every minute is near 60; a cron that logs once an hour, near 1.
   */
  minutesPerHour: number
  /**
   * On how many of those 7 days it sent anything in that hour. A service that
   * logs only when it starts or fails sends in a few of them, so its normal
   * says nothing about whether it is alive.
   */
  daysSeen: number
}

const DAY_MS = 86_400_000
const HALF_HOUR_MS = 1_800_000

/**
 * How busy each service normally is at this hour, from its logs, spans and
 * metrics together (a minute with a log line and a metric point counts once).
 * Reads only the 7 hours it compares, so it stays cheap with long history.
 */
export async function serviceNormals(
  client: ClickHouseClient,
  services: ServiceKey[],
  at: Date,
): Promise<ServiceNormal[]> {
  if (services.length === 0) return []
  const windows = Array.from({ length: 7 }, (_, i) => {
    const center = at.getTime() - (i + 1) * DAY_MS
    return [new Date(center - HALF_HOUR_MS), new Date(center + HALF_HOUR_MS)] as const
  })
  const inWindows = windows
    .map(
      (_, i) =>
        `(timestamp >= {from${i}:DateTime64(3, 'UTC')} AND timestamp < {to${i}:DateTime64(3, 'UTC')})`,
    )
    .join(' OR ')
  const where = `org_id IN {orgs:Array(UUID)} AND project_id IN {projects:Array(UUID)}
    AND service IN {services:Array(String)} AND (${inWindows})`
  const minutes = (table: string) =>
    `SELECT org_id, project_id, service, toStartOfMinute(timestamp) AS minute
      FROM ${table} WHERE ${where} GROUP BY org_id, project_id, service, minute`
  const result = await client.query({
    query: `SELECT toString(org_id) AS org, toString(project_id) AS project, service,
        uniqExact(minute) AS minutes,
        uniqExact(intDiv(toUnixTimestamp({at:DateTime64(3, 'UTC')}) - toUnixTimestamp(minute) + 43200, 86400)) AS days
      FROM (${minutes('logs')} UNION ALL ${minutes('spans')} UNION ALL ${minutes('metrics')})
      GROUP BY org_id, project_id, service`,
    query_params: {
      orgs: [...new Set(services.map((s) => s.orgId))],
      projects: [...new Set(services.map((s) => s.projectId))],
      services: [...new Set(services.map((s) => s.service))],
      at: toClickHouseTime(at),
      ...Object.fromEntries(
        windows.flatMap(([from, to], i) => [
          [`from${i}`, toClickHouseTime(from)],
          [`to${i}`, toClickHouseTime(to)],
        ]),
      ),
    },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    org: string
    project: string
    service: string
    minutes: string
    days: string
  }>()
  const byKey = new Map(rows.map((r) => [`${r.org}|${r.project}|${r.service}`, r]))
  return services.map((s) => {
    const row = byKey.get(`${s.orgId}|${s.projectId}|${s.service}`)
    return {
      ...s,
      minutesPerHour: Number(row?.minutes ?? 0) / 7,
      daysSeen: Number(row?.days ?? 0),
    }
  })
}

export interface ProductService {
  service: string
  /** The last time inside its data (not when it arrived). */
  last: Date
}

/**
 * The services of one product that sent logs, spans or metrics since then,
 * most recent first: what "Service went quiet" watches, for the product's
 * alert rules and the tools.
 */
export async function productServices(
  client: ClickHouseClient,
  orgId: string,
  projectId: string,
  since: Date,
): Promise<ProductService[]> {
  const last = (table: string) =>
    `SELECT service, max(timestamp) AS last FROM ${table}
      WHERE org_id = {org:UUID} AND project_id = {project:UUID}
        AND timestamp >= {since:DateTime64(3, 'UTC')} AND service != ''
      GROUP BY service`
  const result = await client.query({
    query: `SELECT service, max(last) AS last
      FROM (${last('logs')} UNION ALL ${last('spans')} UNION ALL ${last('metrics')})
      GROUP BY service ORDER BY last DESC LIMIT 200`,
    query_params: { org: orgId, project: projectId, since: toClickHouseTime(since) },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ service: string; last: string }>()
  return rows.map((r) => ({ service: r.service, last: new Date(r.last) }))
}
