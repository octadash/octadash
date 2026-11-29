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
        uniqExact(minute) AS minutes
      FROM (${minutes('logs')} UNION ALL ${minutes('spans')} UNION ALL ${minutes('metrics')})
      GROUP BY org_id, project_id, service`,
    query_params: {
      orgs: [...new Set(services.map((s) => s.orgId))],
      projects: [...new Set(services.map((s) => s.projectId))],
      services: [...new Set(services.map((s) => s.service))],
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
  }>()
  const byKey = new Map(rows.map((r) => [`${r.org}|${r.project}|${r.service}`, Number(r.minutes)]))
  return services.map((s) => ({
    ...s,
    minutesPerHour: (byKey.get(`${s.orgId}|${s.projectId}|${s.service}`) ?? 0) / 7,
  }))
}
