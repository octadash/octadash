import type { ClickHouseClient } from '@clickhouse/client'

/**
 * Postgres databases, from the OpenTelemetry Collector's PostgreSQL receiver:
 * size, connections against the server's limit, and the slowest queries
 * (`db.server.top_query` events, kept with the logs). A database server is
 * named by `postgresql.server` (the address its collector reads it at), or by
 * the collector's host name without it.
 */
export const POSTGRES_METRICS = {
  size: 'postgresql.db_size',
  backends: 'postgresql.backends',
  maxConnections: 'postgresql.connection.max',
} as const

export const POSTGRES_TOP_QUERY_EVENT = 'db.server.top_query'

export interface DatabaseUsage {
  server: string
  database: string
  projectId: string
  sizeBytes: number | null
  /** Size now against a day before (or the first reading of the day). */
  growthBytesDay: number | null
  connections: number | null
  /** The server's limit, the same for every database on it. */
  maxConnections: number | null
  at: Date
}

interface Row {
  server: string
  database: string
  project: string
  name: string
  last: number | null
  first: number | null
  at: string
}

const chTime = (text: string) => new Date(`${text.replace(' ', 'T')}Z`)
const num = (v: number | null) => (v === null || Number.isNaN(Number(v)) ? null : Number(v))

const SERVER = `if(resource['postgresql.server'] != '', resource['postgresql.server'], resource['host.name'])`

/** Puts the readings of each database together; the server's limit goes on each of its databases. */
export function buildDatabases(rows: Row[], since: Date): DatabaseUsage[] {
  const limit = new Map<string, number>()
  for (const r of rows)
    if (r.name === POSTGRES_METRICS.maxConnections && r.last !== null)
      limit.set(r.server, Number(r.last))
  const out = new Map<string, DatabaseUsage>()
  for (const r of rows) {
    if (!r.database) continue
    const at = chTime(r.at)
    const key = `${r.server}\n${r.database}`
    let d = out.get(key)
    if (!d) {
      d = {
        server: r.server,
        database: r.database,
        projectId: r.project,
        sizeBytes: null,
        growthBytesDay: null,
        connections: null,
        maxConnections: limit.get(r.server) ?? null,
        at,
      }
      out.set(key, d)
    }
    if (at > d.at) d.at = at
    if (r.name === POSTGRES_METRICS.size) {
      d.sizeBytes = num(r.last)
      const first = num(r.first)
      d.growthBytesDay = d.sizeBytes !== null && first !== null ? d.sizeBytes - first : null
    } else if (r.name === POSTGRES_METRICS.backends) d.connections = num(r.last)
  }
  // A database that stopped sending is not "now".
  return [...out.values()]
    .filter((d) => d.at >= since)
    .sort((a, b) => a.server.localeCompare(b.server) || a.database.localeCompare(b.database))
}

/** Every database of an organization (or of some products) that sent in the last `minutes`. */
export async function databaseUsage(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[] | null,
  minutes = 10,
): Promise<DatabaseUsage[]> {
  if (projectIds?.length === 0) return []
  const scope = projectIds ? 'AND project_id IN {projects:Array(UUID)}' : ''
  const result = await client.query({
    query: `
      SELECT
        ${SERVER} AS server,
        resource['postgresql.database.name'] AS database,
        argMax(toString(project_id), timestamp) AS project,
        name,
        argMax(value, timestamp) AS last,
        argMin(value, timestamp) AS first,
        max(timestamp) AS at
      FROM metrics
      WHERE org_id = {org:UUID} ${scope}
        AND name IN {names:Array(String)}
        AND timestamp >= now64(3) - INTERVAL 1 DAY
      GROUP BY server, database, name
      HAVING server != ''`,
    query_params: {
      org: orgId,
      projects: projectIds ?? [],
      names: Object.values(POSTGRES_METRICS),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<Row>()
  return buildDatabases(rows, new Date(Date.now() - minutes * 60_000))
}

export interface SlowQuery {
  server: string
  database: string
  projectId: string
  query: string
  calls: number
  /** Time spent running it in the period, in milliseconds. */
  totalMs: number
  /** Per call. */
  meanMs: number
}

/**
 * The queries that took the most time in the last `hours`, from
 * `pg_stat_statements` as the collector reports it: each event carries the
 * calls and time since the one before, so they add up.
 */
export async function slowQueries(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[] | null,
  options: { hours?: number; limit?: number } = {},
): Promise<SlowQuery[]> {
  if (projectIds?.length === 0) return []
  const scope = projectIds ? 'AND project_id IN {projects:Array(UUID)}' : ''
  const result = await client.query({
    query: `
      SELECT
        ${SERVER} AS server,
        attributes['db.namespace'] AS database,
        any(toString(project_id)) AS projectId,
        argMax(attributes['db.query.text'], timestamp) AS query,
        sum(toFloat64OrZero(attributes['postgresql.calls'])) AS calls,
        sum(toFloat64OrZero(attributes['postgresql.total_exec_time'])) AS totalMs
      FROM logs
      WHERE org_id = {org:UUID} ${scope}
        AND timestamp >= now64(9) - toIntervalHour({hours:UInt32})
        AND attributes['event.name'] = {event:String}
      GROUP BY server, database, attributes['postgresql.queryid']
      HAVING calls > 0
      ORDER BY totalMs DESC
      LIMIT {limit:UInt32}`,
    query_params: {
      org: orgId,
      projects: projectIds ?? [],
      hours: options.hours ?? 24,
      limit: options.limit ?? 10,
      event: POSTGRES_TOP_QUERY_EVENT,
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    server: string
    database: string
    projectId: string
    query: string
    calls: number
    totalMs: number
  }>()
  return rows.map((r) => {
    const calls = Number(r.calls)
    const totalMs = Number(r.totalMs)
    return { ...r, calls, totalMs, meanMs: calls > 0 ? totalMs / calls : 0 }
  })
}
