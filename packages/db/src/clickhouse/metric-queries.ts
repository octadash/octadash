import type { ClickHouseClient } from '@clickhouse/client'
import type { EventFilter } from '../event-alert-rules'
import type { MetricAgg, MetricKind } from '../metric-rules'
import { toClickHouseTime } from './events'

/**
 * Reading OpenTelemetry metrics back. Every type lives in one table; what a
 * point means depends on it:
 *
 * - gauge, and a sum that goes up and down (an UpDownCounter): a level at a
 *   moment (CPU, queue size, concurrent calls). Read as avg, min, max or the
 *   last value (summed over series, so 3 workers' queues add up).
 * - a monotonic sum (a Counter): a running total. Read as the increase in
 *   the bucket, or per second. Cumulative points become deltas per series,
 *   and a drop (the process restarted) counts the new value from zero.
 * - histogram, exponential histogram, summary: a distribution. Read as the
 *   average (sum over count) or how many were measured.
 *
 * A series is one combination of service, attributes and resource.
 */

export interface MetricScope {
  orgId: string
  projectIds: string[]
  from: Date
  to: Date
}

/** A key of a point: an attribute, `service`, or `resource.<key>`. */
function keySql(param: string, key: string) {
  if (key === 'service') return 'service'
  if (key.startsWith('resource.')) return `resource[{${param}:String}]`
  return `attributes[{${param}:String}]`
}
const keyName = (key: string) => (key.startsWith('resource.') ? key.slice(9) : key)
const hasSql = (param: string, key: string) =>
  key === 'service'
    ? `service != ''`
    : key.startsWith('resource.')
      ? `mapContains(resource, {${param}:String})`
      : `mapContains(attributes, {${param}:String})`

/** Conditions on the points' attributes, all true, with every value a parameter. */
export function metricFilterSql(filters: EventFilter[]) {
  const parts: string[] = []
  const params: Record<string, string | number> = {}
  filters.forEach((f, i) => {
    const k = `mk${i}`
    const v = `mv${i}`
    params[k] = keyName(f.property)
    const col = keySql(k, f.property)
    switch (f.op) {
      case 'is':
        params[v] = f.value
        parts.push(`${col} = {${v}:String}`)
        break
      case 'is_not':
        params[v] = f.value
        parts.push(`${col} != {${v}:String}`)
        break
      case 'contains':
        params[v] = f.value
        parts.push(`positionCaseInsensitive(${col}, {${v}:String}) > 0`)
        break
      case 'exists':
        parts.push(hasSql(k, f.property))
        break
      case 'missing':
        parts.push(`NOT ${hasSql(k, f.property)}`)
        break
      case 'gt':
      case 'lt':
        params[v] = Number(f.value)
        parts.push(`toFloat64OrNull(${col}) ${f.op === 'gt' ? '>' : '<'} {${v}:Float64}`)
        break
    }
  })
  return { sql: parts.map((p) => `AND ${p}`).join(' '), params }
}

const WHERE = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)} AND name = {name:String}
  AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}`

/** Per point: the deltas a counter or a distribution adds, cumulative points made deltas per series. */
const POINTS = `
  SELECT project_id, timestamp, grp, series, value, temporality,
    ifNull(value, 0) AS v, toFloat64(count) AS c, ifNull(sum, 0) AS s,
    lagInFrame(ifNull(value, 0), 1, ifNull(value, 0)) OVER w AS pv,
    lagInFrame(toFloat64(count), 1, toFloat64(count)) OVER w AS pc,
    lagInFrame(ifNull(sum, 0), 1, ifNull(sum, 0)) OVER w AS ps,
    if(temporality = 'cumulative', if(v - pv < 0, v, v - pv), v) AS dv,
    if(temporality = 'cumulative', if(c - pc < 0, c, c - pc), c) AS dc,
    if(temporality = 'cumulative', if(s - ps < 0, s, s - ps), s) AS ds
  FROM (
    SELECT project_id, timestamp, value, count, sum, temporality, GRP AS grp,
      cityHash64(service, attributes, resource) AS series
    FROM metrics WHERE ${WHERE} FILTERS
  )
  WINDOW w AS (PARTITION BY project_id, series ORDER BY timestamp ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)`

/**
 * The value of each bucket (or the whole range when `step` is null), per
 * product and group. Gauges aggregate per series first, so "last" adds the
 * last value of each series and "avg" averages the series' averages.
 */
function aggregateSql(agg: MetricAgg, step: number | null, groupBy: string | null) {
  const bucket = step
    ? `toStartOfInterval(timestamp, INTERVAL {step:UInt32} SECOND)`
    : `toDateTime64({from:DateTime64(3, 'UTC')}, 3, 'UTC')`
  const seconds = step
    ? '{step:UInt32}'
    : `dateDiff('second', {from:DateTime64(3, 'UTC')}, {to:DateTime64(3, 'UTC')})`
  const perSeries = {
    avg: 'avg(v)',
    min: 'min(v)',
    max: 'max(v)',
    last: 'argMax(v, timestamp)',
    increase: 'sum(dv)',
    rate: 'sum(dv)',
    dist_avg: 'sum(ds)',
    count: 'sum(dc)',
  }[agg]
  const across = {
    avg: 'avg(x)',
    min: 'min(x)',
    max: 'max(x)',
    last: 'sum(x)',
    increase: 'sum(x)',
    rate: `sum(x) / ${seconds}`,
    dist_avg: 'if(sum(n) = 0, 0, sum(x) / sum(n))',
    count: 'sum(x)',
  }[agg]
  const points = POINTS.replace('GRP', groupBy ? keySql('group', groupBy) : `''`)
  return `
    SELECT toString(project_id) AS project, bucket, grp, ${across} AS value, sum(points) AS points
    FROM (
      SELECT project_id, ${bucket} AS bucket, grp, series,
        ${perSeries} AS x, sum(dc) AS n, count() AS points
      FROM (${points})
      WHERE (value IS NOT NULL OR c > 0)
      GROUP BY project_id, bucket, grp, series
    )
    GROUP BY project_id, bucket, grp`
}

function queryParams(
  scope: MetricScope,
  metric: { name: string; filters: EventFilter[] },
  groupBy: string | null,
  extra: Record<string, unknown> = {},
) {
  const filters = metricFilterSql(metric.filters)
  return {
    filters,
    params: {
      org: scope.orgId,
      projects: scope.projectIds,
      name: metric.name,
      from: toClickHouseTime(scope.from),
      to: toClickHouseTime(scope.to),
      ...(groupBy ? { group: keyName(groupBy) } : {}),
      ...filters.params,
      ...extra,
    },
  }
}

export interface MetricPoint {
  projectId: string
  at: Date
  /** The group's value, empty without a group. */
  group: string
  value: number
}

/** A metric over time, one point per bucket of `step` seconds, per product and group (top 10 groups). */
export async function metricSeries(
  client: ClickHouseClient,
  scope: MetricScope,
  metric: { name: string; filters: EventFilter[] },
  agg: MetricAgg,
  step: number,
  groupBy: string | null = null,
): Promise<MetricPoint[]> {
  if (scope.projectIds.length === 0) return []
  const { filters, params } = queryParams(scope, metric, groupBy, { step })
  const sql = aggregateSql(agg, step, groupBy).replace('FILTERS', filters.sql)
  const result = await client.query({
    query: `WITH rows AS (${sql}),
        top AS (SELECT grp FROM rows GROUP BY grp ORDER BY sum(points) DESC LIMIT 10)
      SELECT project, toUnixTimestamp(bucket) AS at, grp, value FROM rows
      WHERE grp IN (SELECT grp FROM top)
      ORDER BY at`,
    query_params: params,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ project: string; at: number; grp: string; value: number }>()
  return rows.map((r) => ({
    projectId: r.project,
    at: new Date(Number(r.at) * 1000),
    group: r.grp,
    value: Number(r.value),
  }))
}

export interface MetricValue {
  projectId: string
  group: string
  value: number
  points: number
}

/** One value for the whole range per product and group: what a metric alert compares. At most 50 groups. */
export async function metricValues(
  client: ClickHouseClient,
  scope: MetricScope,
  metric: { name: string; filters: EventFilter[] },
  agg: MetricAgg,
  groupBy: string | null = null,
): Promise<MetricValue[]> {
  if (scope.projectIds.length === 0) return []
  const { filters, params } = queryParams(scope, metric, groupBy)
  const sql = aggregateSql(agg, null, groupBy).replace('FILTERS', filters.sql)
  const result = await client.query({
    query: `SELECT project, grp, value, points FROM (${sql}) ORDER BY points DESC LIMIT 50`,
    query_params: params,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ project: string; grp: string; value: number; points: string }>()
  return rows.map((r) => ({
    projectId: r.project,
    group: r.grp,
    value: Number(r.value),
    points: Number(r.points),
  }))
}

export interface MetricInfo {
  projectId: string
  name: string
  description: string
  unit: string
  kind: MetricKind
  services: string[]
  /** Attribute keys its points carry (at most 20), for grouping and filters. */
  keys: string[]
  points: number
  last: Date
}

/** Every metric each product sent in the range, the most recent first. */
export async function metricCatalog(
  client: ClickHouseClient,
  scope: MetricScope,
): Promise<MetricInfo[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, name,
        any(description) AS description, any(unit) AS unit,
        multiIf(any(type) = 'gauge' OR (any(type) = 'sum' AND any(is_monotonic) = 0), 'gauge',
          any(type) = 'sum', 'counter', 'distribution') AS kind,
        groupUniqArray(10)(service) AS services,
        arraySlice(arrayFlatten(groupUniqArray(20)(mapKeys(attributes))), 1, 20) AS keys,
        count() AS points, toUnixTimestamp64Milli(max(timestamp)) AS last
      FROM metrics
      WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
        AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}
      GROUP BY project_id, name
      ORDER BY max(timestamp) DESC
      LIMIT 500`,
    query_params: {
      org: scope.orgId,
      projects: scope.projectIds,
      from: toClickHouseTime(scope.from),
      to: toClickHouseTime(scope.to),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    name: string
    description: string
    unit: string
    kind: MetricKind
    services: string[]
    keys: string[]
    points: string
    last: string | number
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    name: r.name,
    description: r.description,
    unit: r.unit,
    kind: r.kind,
    services: r.services.filter(Boolean),
    keys: [...new Set(r.keys)].filter(Boolean),
    points: Number(r.points),
    last: new Date(Number(r.last)),
  }))
}
