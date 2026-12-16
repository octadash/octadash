import type { ClickHouseClient } from '@clickhouse/client'
import { type Bucket, bucketSql, bucketStarts, ISO_TIMES } from './buckets'
import { toClickHouseTime } from './events'
import { stamped } from './inserted'
import type { TrafficScope } from './traffic'

/** One row of `uptime_checks`. */
export interface UptimeCheckRow {
  org_id: string
  project_id: string
  monitor_id: string
  /** UTC, "2026-11-28 12:00:00.000". */
  timestamp: string
  up: 0 | 1
  status_code: number | null
  duration_ms: number | null
  error: string
  cert_days: number | null
  /** Where the host name resolved. */
  ip?: string
  /** Where the redirects led, and each hop. */
  final_url?: string
  redirects?: string[]
  /** Plain http sends people to https (deeper checks only). */
  https_redirect?: 0 | 1 | null
  tls_issuer?: string
  tls_trusted?: 0 | 1 | null
  /** A failed check: what the server answered. A heartbeat: what the job sent. */
  detail?: string
  /** Where the check ran: empty for this server, an `uptime_location` id for a probe. */
  location?: string
  /** Where its time went (see `Stages` in @octadash/uptime); null when not measured. */
  dns_ms?: number | null
  connect_ms?: number | null
  tls_ms?: number | null
  first_byte_ms?: number | null
  /** A heartbeat's run time, from its `/start` call to this ping or failure. */
  run_ms?: number | null
}

/** Median time of each stage over the checks that were up, in milliseconds. */
export interface StageMedians {
  dnsMs: number | null
  connectMs: number | null
  tlsMs: number | null
  firstByteMs: number | null
}

export async function insertUptimeChecks(client: ClickHouseClient, rows: UptimeCheckRow[]) {
  if (rows.length === 0) return
  await client.insert({ table: 'uptime_checks', values: stamped(rows), format: 'JSONEachRow' })
}

export interface MonitorStats {
  monitorId: string
  checks: number
  /** Share of checks that were up, 0 to 1. Null without checks. */
  uptime: number | null
  /** Median response time of the checks that were up, in milliseconds. */
  medianMs: number | null
  lastAt: Date | null
  lastUp: boolean | null
  lastError: string | null
  /** Days until the certificate expires, from the latest deep check. */
  certDays: number | null
  stages: StageMedians
  /** A heartbeat's median run time (from `/start` to its ping), in milliseconds. */
  medianRunMs: number | null
  /** How long the last timed run took, in milliseconds. */
  lastRunMs: number | null
}

interface StatsRow {
  /** Not named monitor_id: in ClickHouse an alias would shadow the column in WHERE. */
  id: string
  checks: string
  ups: string
  median_ms: number | null
  last_at: string | null
  last_up: number | null
  last_error: string | null
  cert_days: number | null
  dns_ms: number | null
  connect_ms: number | null
  tls_ms: number | null
  first_byte_ms: number | null
  median_run_ms: number | null
  last_run_ms: number | null
}

const median = (value: number | null) =>
  value === null || Number.isNaN(value) ? null : Math.round(value)

/**
 * Uptime, response time and the last state of each monitor over the last
 * `days`, or between two moments.
 */
export async function monitorStats(
  client: ClickHouseClient,
  orgId: string,
  monitorIds: string[],
  period: number | { from: Date; to: Date } = 30,
): Promise<Map<string, MonitorStats>> {
  const stats = new Map<string, MonitorStats>()
  if (monitorIds.length === 0) return stats
  const to = typeof period === 'number' ? new Date() : period.to
  const from =
    typeof period === 'number' ? new Date(to.getTime() - period * 86_400_000) : period.from
  const result = await client.query({
    query: `
      SELECT
        toString(monitor_id) AS id,
        count() AS checks,
        countIf(up = 1) AS ups,
        quantileIf(0.5)(duration_ms, up = 1 AND duration_ms IS NOT NULL) AS median_ms,
        max(timestamp) AS last_at,
        argMax(up, timestamp) AS last_up,
        argMax(error, timestamp) AS last_error,
        argMaxIf(cert_days, timestamp, cert_days IS NOT NULL) AS cert_days,
        quantileIf(0.5)(dns_ms, up = 1 AND dns_ms IS NOT NULL) AS dns_ms,
        quantileIf(0.5)(connect_ms, up = 1 AND connect_ms IS NOT NULL) AS connect_ms,
        quantileIf(0.5)(tls_ms, up = 1 AND tls_ms IS NOT NULL) AS tls_ms,
        quantileIf(0.5)(first_byte_ms, up = 1 AND first_byte_ms IS NOT NULL) AS first_byte_ms,
        quantileIf(0.5)(run_ms, run_ms IS NOT NULL) AS median_run_ms,
        argMaxIf(run_ms, timestamp, run_ms IS NOT NULL) AS last_run_ms
      FROM uptime_checks
      WHERE org_id = {org:UUID}
        AND location = ''
        AND monitor_id IN {ids:Array(UUID)}
        AND timestamp >= {from:DateTime64(3, 'UTC')}
        AND timestamp < {to:DateTime64(3, 'UTC')}
      GROUP BY monitor_id`,
    query_params: {
      org: orgId,
      ids: monitorIds,
      from: toClickHouseTime(from),
      to: toClickHouseTime(to),
    },
    format: 'JSONEachRow',
  })
  for (const row of await result.json<StatsRow>()) {
    const checks = Number(row.checks)
    stats.set(row.id, {
      monitorId: row.id,
      checks,
      uptime: checks > 0 ? Number(row.ups) / checks : null,
      medianMs:
        row.median_ms === null || Number.isNaN(row.median_ms) ? null : Math.round(row.median_ms),
      lastAt: row.last_at ? new Date(`${row.last_at.replace(' ', 'T')}Z`) : null,
      lastUp: row.last_up === null ? null : row.last_up === 1,
      lastError: row.last_error || null,
      certDays: row.cert_days,
      stages: {
        dnsMs: median(row.dns_ms),
        connectMs: median(row.connect_ms),
        tlsMs: median(row.tls_ms),
        firstByteMs: median(row.first_byte_ms),
      },
      medianRunMs:
        row.median_run_ms === null || Number.isNaN(row.median_run_ms)
          ? null
          : Math.round(row.median_run_ms),
      lastRunMs: row.last_run_ms,
    })
  }
  return stats
}

export interface UptimeTotals {
  checks: number
  ups: number
  /** Median response time of every check that answered, in milliseconds. */
  medianMs: number | null
}

/** All checks of a scope at once: the "Uptime" and "Response" tiles of the Uptime board. */
export async function uptimeTotals(
  client: ClickHouseClient,
  scope: TrafficScope,
): Promise<UptimeTotals> {
  if (scope.projectIds?.length === 0) return { checks: 0, ups: 0, medianMs: null }
  const result = await client.query({
    query: `
      SELECT
        count() AS checks,
        countIf(up = 1) AS ups,
        quantileIf(0.5)(duration_ms, up = 1 AND duration_ms IS NOT NULL) AS median_ms
      FROM uptime_checks
      WHERE org_id = {org:UUID}
        AND location = ''
        ${scope.projectIds ? 'AND project_id IN {projects:Array(UUID)}' : ''}
        AND timestamp >= {from:DateTime64(3, 'UTC')}
        AND timestamp < {to:DateTime64(3, 'UTC')}`,
    query_params: {
      org: scope.orgId,
      projects: scope.projectIds ?? [],
      from: toClickHouseTime(scope.from),
      to: toClickHouseTime(scope.to),
    },
    format: 'JSONEachRow',
  })
  const [row] = await result.json<{ checks: string; ups: string; median_ms: number | null }>()
  const median = row?.median_ms
  return {
    checks: Number(row?.checks ?? 0),
    ups: Number(row?.ups ?? 0),
    medianMs: median == null || Number.isNaN(median) ? null : Math.round(median),
  }
}

/** Days left on each monitor's certificate, from its latest deep check in the last two days. */
export async function latestCertDays(
  client: ClickHouseClient,
  monitorIds: string[],
): Promise<Map<string, number>> {
  const days = new Map<string, number>()
  if (monitorIds.length === 0) return days
  const result = await client.query({
    query: `
      SELECT toString(monitor_id) AS id, argMax(cert_days, timestamp) AS days
      FROM uptime_checks
      WHERE monitor_id IN {ids:Array(UUID)}
        AND location = ''
        AND cert_days IS NOT NULL
        AND timestamp >= now64(3) - toIntervalDay(2)
      GROUP BY monitor_id`,
    query_params: { ids: monitorIds },
    format: 'JSONEachRow',
  })
  for (const row of await result.json<{ id: string; days: number }>()) days.set(row.id, row.days)
  return days
}

export interface UptimeBucket {
  /** Start of the bucket. */
  at: Date
  checks: number
  /** Checks that failed: one is enough to paint the bucket as down. */
  downs: number
}

export interface ProductUptimeHistory {
  checks: number
  ups: number
  /** Every bucket of the period, empty ones included (no checks). */
  buckets: UptimeBucket[]
}

/**
 * Checks per product (or per monitor) and per hour or day, for the bar of
 * hours in an overview row. Paused or deleted monitors count while they had checks. Products with
 * no check in the period are left out.
 */
export async function uptimeHistory(
  client: ClickHouseClient,
  scope: TrafficScope,
  bucket: Bucket,
  /** `monitor`: one history per monitor instead, for a product's monitor list. */
  by: 'product' | 'monitor' = 'product',
): Promise<Map<string, ProductUptimeHistory>> {
  const history = new Map<string, ProductUptimeHistory>()
  if (scope.projectIds?.length === 0) return history
  const { start } = bucketSql(bucket)
  const result = await client.query({
    query: `
      SELECT
        toString(${by === 'monitor' ? 'monitor_id' : 'project_id'}) AS product,
        ${start}(timestamp, {tz:String}) AS at,
        count() AS checks,
        countIf(up = 0) AS downs
      FROM uptime_checks
      WHERE org_id = {org:UUID}
        AND location = ''
        ${scope.projectIds ? 'AND project_id IN {projects:Array(UUID)}' : ''}
        AND timestamp >= {from:DateTime64(3, 'UTC')}
        AND timestamp < {to:DateTime64(3, 'UTC')}
      GROUP BY product, at
      ORDER BY product, at`,
    query_params: {
      org: scope.orgId,
      projects: scope.projectIds ?? [],
      from: toClickHouseTime(scope.from),
      to: toClickHouseTime(scope.to),
      tz: scope.timeZone ?? 'UTC',
    },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ product: string; at: string; checks: string; downs: string }>()
  const starts = await bucketStarts(client, scope, bucket)
  const found = new Map<string, Map<number, UptimeBucket>>()
  for (const row of rows) {
    const byTime = found.get(row.product) ?? new Map<number, UptimeBucket>()
    const at = new Date(row.at)
    byTime.set(at.getTime(), { at, checks: Number(row.checks), downs: Number(row.downs) })
    found.set(row.product, byTime)
  }
  for (const [product, byTime] of found) {
    let checks = 0
    let downs = 0
    for (const b of byTime.values()) {
      checks += b.checks
      downs += b.downs
    }
    history.set(product, {
      checks,
      ups: checks - downs,
      buckets: starts.map((at) => byTime.get(at.getTime()) ?? { at, checks: 0, downs: 0 }),
    })
  }
  return history
}

/**
 * Median response time of the checks that answered, per hour or day: the
 * "Response time" tab of a product's chart. Empty buckets come back as null.
 */
export async function responseSeries(
  client: ClickHouseClient,
  scope: TrafficScope,
  bucket: Bucket,
): Promise<{ at: Date; medianMs: number | null }[]> {
  if (scope.projectIds?.length === 0) return []
  const { start } = bucketSql(bucket)
  const result = await client.query({
    query: `
      SELECT
        ${start}(timestamp, {tz:String}) AS at,
        quantileIf(0.5)(duration_ms, up = 1 AND duration_ms IS NOT NULL) AS median_ms
      FROM uptime_checks
      WHERE org_id = {org:UUID}
        AND location = ''
        ${scope.projectIds ? 'AND project_id IN {projects:Array(UUID)}' : ''}
        AND timestamp >= {from:DateTime64(3, 'UTC')}
        AND timestamp < {to:DateTime64(3, 'UTC')}
      GROUP BY at
      ORDER BY at`,
    query_params: {
      org: scope.orgId,
      projects: scope.projectIds ?? [],
      from: toClickHouseTime(scope.from),
      to: toClickHouseTime(scope.to),
      tz: scope.timeZone ?? 'UTC',
    },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ at: string; median_ms: number | null }>()
  const found = new Map(
    rows.map((row) => [
      new Date(row.at).getTime(),
      row.median_ms === null || Number.isNaN(row.median_ms) ? null : Math.round(row.median_ms),
    ]),
  )
  const starts = await bucketStarts(client, scope, bucket)
  return starts.map((at) => ({ at, medianMs: found.get(at.getTime()) ?? null }))
}

export interface CheckPoint {
  at: Date
  up: boolean
  statusCode: number | null
  durationMs: number | null
  error: string
}

/**
 * Every check of one monitor in a window, oldest first: the chart and the
 * first failure on an emergency's page. A monitor checked every 30 seconds
 * gives 120 rows an hour, so the window stays short.
 */
export async function monitorChecks(
  client: ClickHouseClient,
  orgId: string,
  monitorId: string,
  from: Date,
  to: Date,
): Promise<CheckPoint[]> {
  const result = await client.query({
    query: `
      SELECT timestamp AS at, up, status_code, duration_ms, error
      FROM uptime_checks
      WHERE org_id = {org:UUID}
        AND location = ''
        AND monitor_id = {monitor:UUID}
        AND timestamp >= {from:DateTime64(3, 'UTC')}
        AND timestamp < {to:DateTime64(3, 'UTC')}
      ORDER BY timestamp
      LIMIT 2000`,
    query_params: {
      org: orgId,
      monitor: monitorId,
      from: toClickHouseTime(from),
      to: toClickHouseTime(to),
    },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    at: string
    up: number
    status_code: number | null
    duration_ms: number | null
    error: string
  }>()
  return rows.map((row) => ({
    at: new Date(row.at),
    up: row.up === 1,
    statusCode: row.status_code,
    durationMs: row.duration_ms,
    error: row.error,
  }))
}

/** The last check of a monitor from one place. `location` is empty for this server. */
export interface PlaceCheck {
  location: string
  at: Date
  up: boolean
  error: string
}

/**
 * The last check of each monitor from each place in the last 15 minutes, for
 * "Down from Frankfurt only" on the Uptime board. Monitors checked from this
 * server alone come back with one place.
 */
export async function placesNow(
  client: ClickHouseClient,
  orgId: string,
  monitorIds: string[],
): Promise<Map<string, PlaceCheck[]>> {
  const places = new Map<string, PlaceCheck[]>()
  if (monitorIds.length === 0) return places
  const result = await client.query({
    query: `
      SELECT
        toString(monitor_id) AS id,
        location AS place,
        max(timestamp) AS at,
        argMax(up, timestamp) AS up,
        argMax(error, timestamp) AS error
      FROM uptime_checks
      WHERE org_id = {org:UUID}
        AND monitor_id IN {ids:Array(UUID)}
        AND timestamp >= now64(3) - toIntervalMinute(15)
      GROUP BY monitor_id, location`,
    query_params: { org: orgId, ids: monitorIds },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    id: string
    place: string
    at: string
    up: number
    error: string
  }>()
  for (const row of rows) {
    const list = places.get(row.id) ?? []
    list.push({ location: row.place, at: new Date(row.at), up: row.up === 1, error: row.error })
    places.set(row.id, list)
  }
  return places
}

/** When each probe last sent a check, over the last week: "seen 20 s ago" in Settings. */
export async function locationsLastSeen(client: ClickHouseClient): Promise<Map<string, Date>> {
  const result = await client.query({
    query: `
      SELECT location AS place, max(timestamp) AS at
      FROM uptime_checks
      WHERE location != '' AND timestamp >= now64(3) - toIntervalDay(7)
      GROUP BY location`,
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ place: string; at: string }>()
  return new Map(rows.map((row) => [row.place, new Date(row.at)]))
}

/** One day of a status page's bar: checks and failed checks outside maintenance. */
export interface StatusDay {
  /** The day, `2026-12-16`, in the page's time zone. */
  day: string
  checks: number
  downs: number
}

/**
 * Checks per monitor and day for status pages, this server's only. Checks
 * inside a maintenance window of that monitor (`skip`) do not count, so a
 * planned stop does not lower the percentage.
 */
export async function statusDays(
  client: ClickHouseClient,
  orgId: string,
  monitorIds: string[],
  range: { from: Date; to: Date; timeZone: string },
  skip: { monitorId: string; from: Date; to: Date }[] = [],
): Promise<Map<string, StatusDay[]>> {
  const days = new Map<string, StatusDay[]>()
  if (monitorIds.length === 0) return days
  const result = await client.query({
    query: `
      SELECT
        toString(monitor_id) AS monitor,
        toString(toDate(timestamp, {tz:String})) AS day,
        countIf(NOT skipped) AS checks,
        countIf(up = 0 AND NOT skipped) AS downs
      FROM (
        SELECT
          monitor_id,
          timestamp,
          up,
          arrayExists(
            (m, f, t) -> m = toString(monitor_id) AND timestamp >= f AND timestamp < t,
            {skipMonitors:Array(String)},
            {skipFrom:Array(DateTime64(3, 'UTC'))},
            {skipTo:Array(DateTime64(3, 'UTC'))}
          ) AS skipped
        FROM uptime_checks
        WHERE org_id = {org:UUID}
          AND location = ''
          AND monitor_id IN {monitors:Array(UUID)}
          AND timestamp >= {from:DateTime64(3, 'UTC')}
          AND timestamp < {to:DateTime64(3, 'UTC')}
      )
      GROUP BY monitor, day
      ORDER BY monitor, day`,
    query_params: {
      org: orgId,
      monitors: monitorIds,
      from: toClickHouseTime(range.from),
      to: toClickHouseTime(range.to),
      tz: range.timeZone,
      skipMonitors: skip.map((s) => s.monitorId),
      skipFrom: skip.map((s) => toClickHouseTime(s.from)),
      skipTo: skip.map((s) => toClickHouseTime(s.to)),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ monitor: string; day: string; checks: string; downs: string }>()
  for (const row of rows) {
    const list = days.get(row.monitor) ?? []
    list.push({ day: row.day, checks: Number(row.checks), downs: Number(row.downs) })
    days.set(row.monitor, list)
  }
  return days
}
