import type { ClickHouseClient } from '@clickhouse/client'
import { ISO_TIMES } from './buckets'
import { toClickHouseTime } from './events'

export interface SourceActivity {
  /** When the source last sent anything, in the last 30 days. */
  last: Date | null
  /** Page views in the last 24 hours (Traffic). */
  pageviews: number
  /** Other events in the last 24 hours (Product usage). */
  events: number
}

/**
 * What each source of a product sent: its last data in 30 days and its counts
 * of the last 24 hours, per area. Sources that sent nothing are left out.
 */
export async function sourceActivity(
  client: ClickHouseClient,
  orgId: string,
  projectId: string,
  now = new Date(),
): Promise<Map<string, SourceActivity>> {
  const result = await client.query({
    query: `
      SELECT toString(source_id) AS source,
        max(received_at) AS last,
        countIf(event IN ('$pageview', '$screen') AND received_at >= {day:DateTime64(3, 'UTC')}) AS pageviews,
        countIf(event NOT IN ('$pageview', '$pageleave', '$screen', '$web_vitals', '$autocapture', '$rageclick', '$dead_click') AND received_at >= {day:DateTime64(3, 'UTC')}) AS events
      FROM events
      WHERE org_id = {org:UUID} AND project_id = {project:UUID}
        AND timestamp >= {month:DateTime64(3, 'UTC')}
      GROUP BY source_id`,
    query_params: {
      org: orgId,
      project: projectId,
      day: toClickHouseTime(new Date(now.getTime() - 86_400_000)),
      month: toClickHouseTime(new Date(now.getTime() - 30 * 86_400_000)),
    },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    source: string
    last: string
    pageviews: string
    events: string
  }>()
  return new Map(
    rows.map((row) => [
      row.source,
      {
        last: row.last ? new Date(row.last) : null,
        pageviews: Number(row.pageviews),
        events: Number(row.events),
      },
    ]),
  )
}

/** When a source last sent each kind of data; `any` is the newest of them. */
export interface SourceLastData {
  any: Date
  pageview?: Date
  event?: Date
  error?: Date
  log?: Date
}

type Kind = 'pageview' | 'event' | 'error' | 'log'

/** The last data of each source and kind in a window, for some products per table. */
async function lastData(
  client: ClickHouseClient,
  orgId: string,
  products: { events: string[]; errors: string[]; logs: string[] },
  from: Date,
  to: Date | null,
): Promise<{ source: string; project: string; kind: Kind; last: Date }[]> {
  const where = (key: string) => `org_id = {org:UUID} AND project_id IN {${key}:Array(UUID)}
    AND timestamp >= {from:DateTime64(3, 'UTC')}${to ? ` AND timestamp < {to:DateTime64(3, 'UTC')}` : ''}`
  const parts = [
    products.events.length > 0
      ? `SELECT toString(source_id) AS source, toString(project_id) AS project,
        if(event IN ('$pageview', '$screen'), 'pageview', 'event') AS kind, max(received_at) AS last
        FROM events WHERE ${where('events')} AND event NOT IN ('$pageleave', '$web_vitals', '$autocapture', '$rageclick', '$dead_click') GROUP BY source_id, project_id, kind`
      : '',
    products.errors.length > 0
      ? `SELECT toString(source_id), toString(project_id), 'error', max(received_at)
        FROM errors WHERE ${where('errors')} GROUP BY source_id, project_id`
      : '',
    products.logs.length > 0
      ? `SELECT toString(source_id), toString(project_id), 'log', toDateTime64(max(timestamp), 3, 'UTC')
        FROM logs WHERE ${where('logs')} GROUP BY source_id, project_id`
      : '',
  ].filter(Boolean)
  if (parts.length === 0) return []
  const result = await client.query({
    query: parts.join('\n      UNION ALL\n      '),
    query_params: {
      org: orgId,
      events: products.events,
      errors: products.errors,
      logs: products.logs,
      from: toClickHouseTime(from),
      ...(to ? { to: toClickHouseTime(to) } : {}),
    },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ source: string; project: string; kind: string; last: string }>()
  return rows.map((row) => ({
    source: row.source,
    project: row.project,
    kind: row.kind as Kind,
    last: new Date(row.last),
  }))
}

/**
 * When each source of these products last sent each kind of data (page
 * views, other events, errors, logs) since a time. The empty pages use it to
 * tell a source that never sent from one gone silent, and a real zero from
 * silence. Sources that sent nothing are left out.
 *
 * The last day is read first; the days before only for the products and
 * tables that sent nothing of a kind in it, so a product sending every day
 * costs a day of rows, not 30. An event that arrives late with an old time is
 * not counted as the last data when the source also sent in the last day.
 */
export async function sourcesLastData(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  since: Date,
  now = new Date(),
): Promise<Map<string, SourceLastData>> {
  if (projectIds.length === 0) return new Map()
  const day = new Date(Math.max(since.getTime(), now.getTime() - 86_400_000))
  const all = { events: projectIds, errors: projectIds, logs: projectIds }
  const recent = await lastData(client, orgId, all, day, null)
  const has = new Set(recent.map((r) => `${r.project}:${r.kind}`))
  const missing = (kinds: Kind[]) =>
    projectIds.filter((id) => kinds.some((kind) => !has.has(`${id}:${kind}`)))
  const older =
    day > since
      ? await lastData(
          client,
          orgId,
          {
            events: missing(['pageview', 'event']),
            errors: missing(['error']),
            logs: missing(['log']),
          },
          since,
          day,
        )
      : []
  const out = new Map<string, SourceLastData>()
  // Newer first: a source's kind keeps the time from the last day when it has one.
  for (const row of [...recent, ...older]) {
    const seen = out.get(row.source) ?? { any: row.last }
    if (row.last > seen.any) seen.any = row.last
    if (!seen[row.kind]) seen[row.kind] = row.last
    out.set(row.source, seen)
  }
  return out
}
