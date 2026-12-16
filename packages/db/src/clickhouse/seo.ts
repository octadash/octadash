import type { ClickHouseClient } from '@clickhouse/client'
import { toClickHouseTime } from './events'
import { CHANNEL_SQL } from './traffic'

/** One product's visits from search engines: the last 7 whole days and the 4 weeks before. */
export interface SearchVisits {
  projectId: string
  /** Visits (a visitor's day) whose first page came from a search engine, last 7 days. */
  week: number
  /** The same over the 28 days before, divided by 4: a usual week. */
  usualWeek: number
}

/**
 * Visits from search engines (the Search channel of Traffic, read from each
 * visit's first page) of some products: the last 7 days against a usual week
 * of the 4 before. Products with none in both come back with zeros.
 */
export async function searchVisits(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  now: Date,
): Promise<SearchVisits[]> {
  if (projectIds.length === 0) return []
  // Whole UTC days: the 7 before today, and the 28 before those.
  const day = 86_400_000
  const today = new Date(Math.floor(now.getTime() / day) * day)
  const weekStart = new Date(today.getTime() - 7 * day)
  const from = new Date(today.getTime() - 35 * day)
  const result = await client.query({
    query: `SELECT toString(project_id) AS project,
        countIf(d >= {week:DateTime64(3, 'UTC')} AND channel = 'search') AS week,
        countIf(d < {week:DateTime64(3, 'UTC')} AND channel = 'search') AS before
      FROM (
        SELECT project_id, if(distinct_id != '', distinct_id, visitor_id) AS v,
          toStartOfDay(timestamp) AS d, argMin(${CHANNEL_SQL}, timestamp) AS channel
        FROM events
        WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
          AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}
          AND event IN ('$pageview', '$screen') AND is_bot = 0
        GROUP BY project_id, v, d
      )
      GROUP BY project_id`,
    query_params: {
      org: orgId,
      projects: projectIds,
      from: toClickHouseTime(from),
      to: toClickHouseTime(today),
      week: toClickHouseTime(weekStart),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ project: string; week: string; before: string }>()
  const found = new Map(rows.map((r) => [r.project, r]))
  return projectIds.map((id) => {
    const row = found.get(id)
    return {
      projectId: id,
      week: Number(row?.week ?? 0),
      usualWeek: Number(row?.before ?? 0) / 4,
    }
  })
}
