import type { ClickHouseClient } from '@clickhouse/client'
import type { EventFilter } from '../event-alert-rules'
import { type Bucket, bucketSql, bucketStarts, ISO_TIMES } from './buckets'
import { filterSql } from './event-alerts'
import { toClickHouseTime } from './events'
import { CLIENT_OF, clientParam, type UsageScope } from './usage'

/**
 * One event of Product usage looked at closely: how many and who, filtered by
 * its properties and split by one of them ("call_ended by outcome", per hour).
 * Every query takes the organization and a list of products, so one product,
 * a group and every product read the same way. Bots are left out.
 */

const PERSON = `if(distinct_id != '', distinct_id, visitor_id)`
const IN_SOURCES = `(empty({sources:Array(UUID)}) OR source_id IN {sources:Array(UUID)})
  AND ({client:String} = '*' OR ${CLIENT_OF} = {client:String})`
const MATCHES = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)} AND ${IN_SOURCES}
  AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}
  AND event = {event:String} AND is_bot = 0`
/**
 * The property's value as one text: "-" when the event does not have it,
 * "=" and the value otherwise (a string as sent, a number or a boolean as its
 * JSON), so "missing" and an empty string stay apart.
 */
const VALUE_KEY = `if(JSONHas(properties, {by:String}),
  concat('=', if(JSONType(properties, {by:String}) = 'String',
    JSONExtractString(properties, {by:String}), JSONExtractRaw(properties, {by:String}))),
  '-')`
const OTHER = '*'

/** Lines the chart draws; the rest add up to an "other" line. */
export const BREAKDOWN_LINES = 8
/** Values the list names; the rest add up to "other". */
export const BREAKDOWN_VALUES = 50

export interface EventQuery {
  event: string
  filters: EventFilter[]
  /** The property to split by, or null for the event as a whole. */
  by: string | null
}

export interface EventValue {
  /** The property's value; null for events that do not have it. */
  value: string | null
  count: number
  people: number
}

export interface EventBreakdown {
  count: number
  people: number
  /** The most common values, most first; empty without `by`. */
  values: EventValue[]
  /** What the values left out of the list add up to, or null when none was. */
  other: { count: number; people: number } | null
  /**
   * Events per bucket for each line, every bucket of the period present: the
   * most common values (null for missing), then "other" for the rest; without
   * `by`, one line with `value` undefined.
   */
  lines: { value: string | null | undefined; other?: true; points: { at: Date; count: number }[] }[]
}

function scopeParams(scope: UsageScope, query: EventQuery) {
  const filters = filterSql(query.filters)
  return {
    sql: filters.sql,
    params: {
      org: scope.orgId,
      projects: scope.projectIds,
      sources: scope.sourceIds ?? [],
      from: toClickHouseTime(scope.from),
      to: toClickHouseTime(scope.to),
      tz: scope.timeZone ?? 'UTC',
      client: clientParam(scope.client),
      event: query.event,
      ...(query.by ? { by: query.by } : {}),
      ...filters.params,
    },
  }
}

const valueFromKey = (key: string) => (key === '-' ? null : key.slice(1))

export async function eventBreakdown(
  client: ClickHouseClient,
  scope: UsageScope,
  query: EventQuery,
  bucket: Bucket,
  limits: { lines?: number; values?: number } = {},
): Promise<EventBreakdown> {
  const linesLimit = limits.lines ?? BREAKDOWN_LINES
  const limit = Math.max(limits.values ?? BREAKDOWN_VALUES, linesLimit)
  const empty: EventBreakdown = { count: 0, people: 0, values: [], other: null, lines: [] }
  if (scope.projectIds.length === 0) return empty
  const { sql, params } = scopeParams(scope, query)
  const where = `${MATCHES} ${sql}`
  const { start } = bucketSql(bucket)

  const [totals, values] = await Promise.all([
    client
      .query({
        query: `SELECT count() AS count, uniqIf(${PERSON}, ${PERSON} != '') AS people
          FROM events WHERE ${where}`,
        query_params: params,
        format: 'JSONEachRow',
      })
      .then((r) => r.json<{ count: string; people: string }>()),
    query.by
      ? client
          .query({
            query: `SELECT ${VALUE_KEY} AS key, count() AS count,
                uniqIf(${PERSON}, ${PERSON} != '') AS people
              FROM events WHERE ${where}
              GROUP BY key ORDER BY count DESC, key LIMIT {limit:UInt32}`,
            query_params: { ...params, limit: limit + 1 },
            format: 'JSONEachRow',
          })
          .then((r) => r.json<{ key: string; count: string; people: string }>())
      : Promise.resolve([]),
  ])
  const count = Number(totals[0]?.count ?? 0)
  const people = Number(totals[0]?.people ?? 0)
  if (count === 0) return empty

  // One more than shown says whether anything was left out.
  const shown = values.slice(0, limit)
  const rest = values.length > limit
  const drawn = shown.slice(0, linesLimit)
  const top = drawn.map((v) => v.key)
  const otherLine = values.length > linesLimit
  const listed = shown.map((v) => v.key)
  const [series, starts, otherPeople] = await Promise.all([
    client
      .query({
        query: `SELECT ${start}(timestamp, {tz:String}) AS at,
            ${query.by ? `if(${VALUE_KEY} IN {top:Array(String)}, ${VALUE_KEY}, '${OTHER}')` : `''`} AS key,
            count() AS count
          FROM events WHERE ${where}
          GROUP BY at, key`,
        query_params: { ...params, top },
        clickhouse_settings: ISO_TIMES,
        format: 'JSONEachRow',
      })
      .then((r) => r.json<{ at: string; key: string; count: string }>()),
    bucketStarts(client, scope, bucket),
    rest
      ? client
          .query({
            query: `SELECT uniqIf(${PERSON}, ${PERSON} != '') AS people FROM events
              WHERE ${where} AND ${VALUE_KEY} NOT IN {listed:Array(String)}`,
            query_params: { ...params, listed },
            format: 'JSONEachRow',
          })
          .then((r) => r.json<{ people: string }>())
      : Promise.resolve([]),
  ])

  const byKey = new Map<string, Map<number, number>>()
  for (const row of series) {
    const points = byKey.get(row.key) ?? new Map<number, number>()
    points.set(new Date(row.at).getTime(), Number(row.count))
    byKey.set(row.key, points)
  }
  const pointsOf = (key: string) =>
    starts.map((at) => ({ at, count: byKey.get(key)?.get(at.getTime()) ?? 0 }))

  const named = shown.map((v) => ({
    value: valueFromKey(v.key),
    count: Number(v.count),
    people: Number(v.people),
  }))
  const listedCount = named.reduce((sum, v) => sum + v.count, 0)
  return {
    count,
    people,
    values: named,
    other: rest
      ? { count: count - listedCount, people: Number(otherPeople[0]?.people ?? 0) }
      : null,
    lines: query.by
      ? [
          ...drawn.map((v) => ({ value: valueFromKey(v.key), points: pointsOf(v.key) })),
          ...(otherLine ? [{ value: null, other: true as const, points: pointsOf(OTHER) }] : []),
        ]
      : [{ value: undefined, points: pointsOf('') }],
  }
}

export interface EventProperty {
  key: string
  /** Of the latest events read, how many have it. */
  count: number
}

/**
 * The properties an event carries, read from its latest events in the period
 * (up to 5,000): `client` first (where the person did it), then the app's
 * own and the SDK's (`$...`) after, most common first: what the page offers
 * to filter and split by.
 */
export async function eventProperties(
  client: ClickHouseClient,
  scope: UsageScope,
  event: string,
  limit = 100,
): Promise<EventProperty[]> {
  if (scope.projectIds.length === 0) return []
  const { params } = scopeParams(scope, { event, filters: [], by: null })
  const result = await client.query({
    query: `SELECT key, count() AS count FROM (
        SELECT properties FROM events WHERE ${MATCHES}
        ORDER BY timestamp DESC LIMIT 5000
      ) ARRAY JOIN JSONExtractKeys(properties) AS key
      GROUP BY key ORDER BY key != 'client', startsWith(key, '$'), count DESC, key
      LIMIT {limit:UInt32}`,
    query_params: { ...params, limit },
    format: 'JSONEachRow',
  })
  return (await result.json<{ key: string; count: string }>()).map((r) => ({
    key: r.key,
    count: Number(r.count),
  }))
}

/** What a saved chart reads of an event: how many, how many people, or the sum of a number property. */
export type EventChartMeasure = 'count' | 'people' | 'sum'

export interface EventChartQuery extends EventQuery {
  measure: EventChartMeasure
  /** The number property a sum adds up. */
  property: string | null
}

export interface EventChart {
  /** The measure over the whole period. */
  total: number
  /**
   * One line per value of `by` (the most of the measure first, at most
   * `lines`, then "other"), or one line without it; every bucket present.
   */
  lines: { value: string | null | undefined; other?: true; points: { at: Date; value: number }[] }[]
}

/** A property read as a number, whether the app sent 5 or "5". */
const NUMBER = `coalesce(toFloat64OrNull(JSONExtractRaw(properties, {measure:String})),
  toFloat64OrNull(JSONExtractString(properties, {measure:String})))`

/**
 * One event as a saved chart draws it: the measure per bucket, split by a
 * property when asked. People are counted per bucket, so a line's points do
 * not add up to the total (one person on two days counts once in it).
 */
export async function eventChart(
  client: ClickHouseClient,
  scope: UsageScope,
  query: EventChartQuery,
  bucket: Bucket,
  linesLimit = BREAKDOWN_LINES,
): Promise<EventChart> {
  if (scope.projectIds.length === 0) return { total: 0, lines: [] }
  const sum = query.measure === 'sum' && query.property
  const value =
    query.measure === 'people'
      ? `uniqIf(${PERSON}, ${PERSON} != '')`
      : sum
        ? `sum(ifNull(${NUMBER}, 0))`
        : 'count()'
  const { sql, params: base } = scopeParams(scope, query)
  const params = { ...base, ...(sum ? { measure: query.property } : {}) }
  const where = `${MATCHES} ${sql}`
  const { start } = bucketSql(bucket)
  const [totals, values] = await Promise.all([
    client
      .query({
        query: `SELECT ${value} AS value FROM events WHERE ${where}`,
        query_params: params,
        format: 'JSONEachRow',
      })
      .then((r) => r.json<{ value: number | string }>()),
    query.by
      ? client
          .query({
            query: `SELECT ${VALUE_KEY} AS key, ${value} AS value FROM events WHERE ${where}
              GROUP BY key ORDER BY value DESC, key LIMIT {limit:UInt32}`,
            query_params: { ...params, limit: linesLimit + 1 },
            format: 'JSONEachRow',
          })
          .then((r) => r.json<{ key: string; value: number | string }>())
      : Promise.resolve([]),
  ])
  const total = Number(totals[0]?.value ?? 0)
  const top = values.slice(0, linesLimit).map((v) => v.key)
  const otherLine = values.length > linesLimit
  const [series, starts] = await Promise.all([
    client
      .query({
        query: `SELECT ${start}(timestamp, {tz:String}) AS at,
            ${query.by ? `if(${VALUE_KEY} IN {top:Array(String)}, ${VALUE_KEY}, '${OTHER}')` : `''`} AS key,
            ${value} AS value
          FROM events WHERE ${where}
          GROUP BY at, key`,
        query_params: { ...params, top },
        clickhouse_settings: ISO_TIMES,
        format: 'JSONEachRow',
      })
      .then((r) => r.json<{ at: string; key: string; value: number | string }>()),
    bucketStarts(client, scope, bucket),
  ])
  const byKey = new Map<string, Map<number, number>>()
  for (const row of series) {
    const points = byKey.get(row.key) ?? new Map<number, number>()
    points.set(new Date(row.at).getTime(), Number(row.value))
    byKey.set(row.key, points)
  }
  const pointsOf = (key: string) =>
    starts.map((at) => ({ at, value: byKey.get(key)?.get(at.getTime()) ?? 0 }))
  return {
    total,
    lines: query.by
      ? [
          ...top.map((key) => ({ value: valueFromKey(key), points: pointsOf(key) })),
          ...(otherLine ? [{ value: null, other: true as const, points: pointsOf(OTHER) }] : []),
        ]
      : [{ value: undefined, points: pointsOf('') }],
  }
}
