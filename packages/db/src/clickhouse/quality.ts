import type { ClickHouseClient } from '@clickhouse/client'
import { ISO_TIMES } from './buckets'
import { toClickHouseTime } from './events'
import { DROPPED_PREFIX } from './received'

/**
 * Data quality: whether what the products send can be trusted. Each part is
 * one query over a fixed window, run in parallel; the costly ones (duplicates,
 * test data, properties that went missing) read a share of the rows picked by
 * a hash of the event id when a product sends many, so the page costs about
 * the same at a thousand events a day and at a hundred million. A duplicate
 * keeps its id, so it falls in the same share as its first copy.
 */

const DAY = 86_400_000

/** The kinds of data a product can send, for coverage. */
export const QUALITY_KINDS = ['pageview', 'event', 'error', 'log', 'span'] as const
export type QualityKind = (typeof QUALITY_KINDS)[number]

/** Rows read per product before the sampled parts start reading a share. */
export const QUALITY_SAMPLE_ROWS = 2_000_000

/** Hosts and environments that mean a developer's machine or a test, not production. */
export const TEST_HOSTS = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '::1']
export const TEST_HOST_SUFFIXES = ['.localhost', '.local', '.test', '.internal']
export const TEST_ENVIRONMENTS = ['development', 'dev', 'local', 'test', 'testing']

/** A property seen on almost every event before and on almost none in the last 24 hours. */
export const MISSING_BEFORE_SHARE = 0.8
export const MISSING_NOW_SHARE = 0.05
/** Events of one name needed in each window before its properties are compared. */
export const MISSING_MIN_EVENTS = 50

export interface KindCoverage {
  /** Items in the last 7 days. */
  items: number
  /** Newest arrival in the last 30 days. */
  last: Date | null
}

export interface DataDelay {
  /** Events received in the last 24 hours. */
  events: number
  /** Seconds between the time an event says and its arrival (median, 95th percentile). */
  sentP50: number | null
  sentP95: number | null
  /** Events that arrived more than an hour after they happened (an app offline, a backfill). */
  late: number
  /** Events dated more than five minutes after they arrived: a device clock ahead. */
  future: number
  /** Seconds between arrival and being written, inside Octadash (the queue). */
  queueP50: number | null
  queueP95: number | null
}

export interface TestDataRow {
  where: 'host' | 'environment'
  value: string
  /** Estimated when the product sends many (see `sampled`). */
  items: number
}

export interface MissingProperty {
  event: string
  property: string
  /** Share of the events that had it before (24 to 48 hours ago) and in the last 24 hours. */
  before: number
  now: number
}

export interface LeftOutRow {
  /** What was left out: `events`, `logs`, `spans`, `sentry.attachment`... */
  kind: string
  /** One of DISCARDS in the ingest (fates.ts). */
  reason: string
  items: number
}

export interface ProductDataQuality {
  projectId: string
  coverage: Record<QualityKind, KindCoverage>
  delay: DataDelay
  /** Copies of an event already received (same id), in the last 24 hours, estimated when sampled. */
  duplicates: number
  /** Share of the rows the sampled parts read: 1 reads all. */
  sampled: number
  testData: TestDataRow[]
  missing: MissingProperty[]
  /** What the ingest took and left out on purpose, in the last 7 days. */
  leftOut: LeftOutRow[]
}

const emptyCoverage = (): Record<QualityKind, KindCoverage> => ({
  pageview: { items: 0, last: null },
  event: { items: 0, last: null },
  error: { items: 0, last: null },
  log: { items: 0, last: null },
  span: { items: 0, last: null },
})

const emptyDelay = (): DataDelay => ({
  events: 0,
  sentP50: null,
  sentP95: null,
  late: 0,
  future: 0,
  queueP50: null,
  queueP95: null,
})

/** One out of `mod` rows is read: 1 when the product sends few enough. */
export function sampleModulo(rows: number, budget = QUALITY_SAMPLE_ROWS): number {
  return rows <= budget ? 1 : Math.ceil(rows / budget)
}

/** A finite number or null (ClickHouse answers nan for a quantile of nothing). */
const seconds = (value: string | number | null | undefined) => {
  const n = Number(value)
  return value === null || value === undefined || !Number.isFinite(n) ? null : n
}

async function rows<T>(
  client: ClickHouseClient,
  query: string,
  params: Record<string, unknown>,
): Promise<T[]> {
  const result = await client.query({
    query,
    query_params: params,
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  return result.json<T>()
}

/** Items of each kind per product in 7 days, and the newest arrival in 30. */
async function coverage(
  client: ClickHouseClient,
  params: Record<string, unknown>,
): Promise<{ project: string; kind: QualityKind; items: string; last: string }[]> {
  const where = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
    AND timestamp >= {month:DateTime64(3, 'UTC')}`
  return rows(
    client,
    `
    SELECT toString(project_id) AS project,
      if(event IN ('$pageview', '$screen'), 'pageview', 'event') AS kind,
      countIf(received_at >= {week:DateTime64(3, 'UTC')}) AS items, max(received_at) AS last
      FROM events WHERE ${where} AND event NOT IN ('$pageleave', '$web_vitals', '$autocapture', '$rageclick', '$dead_click') GROUP BY project, kind
    UNION ALL
    SELECT toString(project_id), 'error', countIf(received_at >= {week:DateTime64(3, 'UTC')}),
      max(received_at)
      FROM errors WHERE ${where} GROUP BY project_id
    UNION ALL
    SELECT toString(project_id), 'log', countIf(observed_at >= {week:DateTime64(3, 'UTC')}),
      max(observed_at)
      FROM logs WHERE ${where} GROUP BY project_id
    UNION ALL
    SELECT toString(project_id), 'span', countIf(timestamp >= {week:DateTime64(3, 'UTC')}),
      toDateTime64(max(timestamp), 3, 'UTC')
      FROM spans WHERE ${where} GROUP BY project_id`,
    params,
  )
}

/**
 * How late events arrive and how long they wait inside Octadash, in the last
 * 24 hours. Rows written before `inserted_at` existed read as 1970 and are
 * left out of the queue time.
 */
async function delays(client: ClickHouseClient, params: Record<string, unknown>) {
  return rows<{
    project: string
    events: string
    sent_p50: number | null
    sent_p95: number | null
    late: string
    future: string
    queue_p50: number | null
    queue_p95: number | null
  }>(
    client,
    `
    SELECT toString(project_id) AS project, count() AS events,
      quantileTDigestIf(0.5)(sent, sent >= 0) AS sent_p50,
      quantileTDigestIf(0.95)(sent, sent >= 0) AS sent_p95,
      countIf(sent > 3600) AS late, countIf(sent < -300) AS future,
      quantileTDigestIf(0.5)(queued, written) AS queue_p50,
      quantileTDigestIf(0.95)(queued, written) AS queue_p95
    FROM (
      SELECT project_id,
        dateDiff('millisecond', timestamp, received_at) / 1000 AS sent,
        dateDiff('millisecond', received_at, inserted_at) / 1000 AS queued,
        inserted_at > toDateTime64('2000-01-01 00:00:00', 3, 'UTC') AS written
      FROM events
      WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
        AND timestamp >= {week:DateTime64(3, 'UTC')} AND received_at >= {day:DateTime64(3, 'UTC')}
    )
    GROUP BY project_id`,
    params,
  )
}

/** Events per product in the last 24 hours (from the day before, by timestamp), to size the sample. */
async function volumes(client: ClickHouseClient, params: Record<string, unknown>) {
  return rows<{ project: string; events: string }>(
    client,
    `
    SELECT toString(project_id) AS project, count() AS events
    FROM events
    WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
      AND timestamp >= {twoDays:DateTime64(3, 'UTC')}
    GROUP BY project_id`,
    params,
  )
}

/** Copies of an event id in the last 24 hours, on the share of rows given per product. */
async function duplicates(
  client: ClickHouseClient,
  params: Record<string, unknown>,
  mods: Map<string, number>,
) {
  return rows<{ project: string; copies: string }>(
    client,
    `
    SELECT toString(project_id) AS project, count() - uniqExact(uuid) AS copies
    FROM events
    WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
      AND timestamp >= {week:DateTime64(3, 'UTC')} AND received_at >= {day:DateTime64(3, 'UTC')}
      AND cityHash64(uuid) % transform(toString(project_id), {modKeys:Array(String)}, {modValues:Array(UInt32)}, toUInt32(1)) = 0
    GROUP BY project_id`,
    { ...params, modKeys: [...mods.keys()], modValues: [...mods.values()] },
  )
}

/** Events and errors from a developer's machine or a test environment, in the last 7 days. */
async function testData(
  client: ClickHouseClient,
  params: Record<string, unknown>,
  mods: Map<string, number>,
) {
  const hostTest = `(host IN {hosts:Array(String)} OR ${TEST_HOST_SUFFIXES.map(
    (_, i) => `endsWith(host, {suffix${i}:String})`,
  ).join(' OR ')})`
  const suffixes = Object.fromEntries(TEST_HOST_SUFFIXES.map((s, i) => [`suffix${i}`, s]))
  const environment = `lower(coalesce(
    nullIf(JSONExtractString(properties, '$environment'), ''),
    nullIf(JSONExtractString(properties, 'environment'), ''),
    ''))`
  const mod = `transform(toString(project_id), {modKeys:Array(String)}, {modValues:Array(UInt32)}, toUInt32(1))`
  return rows<{ project: string; where: 'host' | 'environment'; value: string; items: string }>(
    client,
    `
    SELECT project, where, value, sum(items) AS items FROM (
      SELECT toString(project_id) AS project, 'host' AS where, host AS value,
        count() * ${mod} AS items
      FROM events
      WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
        AND timestamp >= {week:DateTime64(3, 'UTC')} AND ${hostTest}
        AND cityHash64(uuid) % ${mod} = 0
      GROUP BY project_id, host
      UNION ALL
      SELECT toString(project_id), 'environment', env, count() * ${mod}
      FROM (
        SELECT project_id, ${environment} AS env FROM events
        WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
          AND timestamp >= {week:DateTime64(3, 'UTC')} AND cityHash64(uuid) % ${mod} = 0
      )
      WHERE env IN {environments:Array(String)}
      GROUP BY project_id, env
      UNION ALL
      SELECT toString(project_id), 'environment', lower(environment), count()
      FROM errors
      WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
        AND timestamp >= {week:DateTime64(3, 'UTC')}
        AND lower(environment) IN {environments:Array(String)}
      GROUP BY project_id, lower(environment)
    )
    GROUP BY project, where, value
    ORDER BY items DESC
    LIMIT 10 BY project`,
    {
      ...params,
      ...suffixes,
      hosts: TEST_HOSTS,
      environments: TEST_ENVIRONMENTS,
      modKeys: [...mods.keys()],
      modValues: [...mods.values()],
    },
  )
}

/**
 * Properties that went missing: for the 30 busiest events of each product,
 * each property's share of the events 24 to 48 hours ago against the last 24
 * hours. A deploy that renamed or dropped a property shows here a day later
 * at most, before the charts that read it go flat.
 */
async function missingProperties(
  client: ClickHouseClient,
  params: Record<string, unknown>,
  mods: Map<string, number>,
) {
  const mod = `transform(toString(project_id), {modKeys:Array(String)}, {modValues:Array(UInt32)}, toUInt32(1))`
  return rows<{
    project: string
    event: string
    property: string
    before: number
    now: number
  }>(
    client,
    `
    WITH windows AS (
      SELECT project_id, event, uuid, properties, received_at >= {day:DateTime64(3, 'UTC')} AS recent
      FROM events
      WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
        AND timestamp >= {week:DateTime64(3, 'UTC')} AND received_at >= {twoDays:DateTime64(3, 'UTC')}
        AND cityHash64(uuid) % ${mod} = 0
    ),
    totals AS (
      SELECT project_id, event, countIf(NOT recent) AS before_n, countIf(recent) AS now_n
      FROM windows GROUP BY project_id, event
      HAVING before_n >= {min:UInt32} AND now_n >= {min:UInt32}
      ORDER BY before_n + now_n DESC
      LIMIT 30 BY project_id
    )
    SELECT toString(k.project_id) AS project, k.event AS event, k.property AS property,
      k.before_has / t.before_n AS before, k.now_has / t.now_n AS now
    FROM (
      SELECT project_id, event, arrayJoin(JSONExtractKeys(properties)) AS property,
        countIf(NOT recent) AS before_has, countIf(recent) AS now_has
      FROM windows
      WHERE (project_id, event) IN (SELECT project_id, event FROM totals)
      GROUP BY project_id, event, property
    ) AS k
    INNER JOIN totals AS t ON t.project_id = k.project_id AND t.event = k.event
    WHERE before >= {beforeShare:Float64} AND now <= {nowShare:Float64}
    ORDER BY project, before DESC
    LIMIT 20 BY project`,
    {
      ...params,
      min: MISSING_MIN_EVENTS,
      beforeShare: MISSING_BEFORE_SHARE,
      nowShare: MISSING_NOW_SHARE,
      modKeys: [...mods.keys()],
      modValues: [...mods.values()],
    },
  )
}

/** What the ingest took and left out on purpose (the `dropped:` rows), in the last 7 days. */
async function leftOut(client: ClickHouseClient, params: Record<string, unknown>) {
  return rows<{ project: string; what: string; reason: string; items: string }>(
    client,
    `
    SELECT toString(project_id) AS project,
      substring(kind, ${DROPPED_PREFIX.length + 1}) AS what,
      JSONExtractString(payload, 'reason') AS reason,
      sum(JSONExtractUInt(payload, 'count')) AS items
    FROM received
    WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
      AND startsWith(kind, {prefix:String}) AND timestamp >= {week:DateTime64(3, 'UTC')}
    GROUP BY project_id, what, reason
    ORDER BY items DESC`,
    { ...params, prefix: DROPPED_PREFIX },
  )
}

/** Data quality of these products: one entry per product, in the order given. */
export async function dataQuality(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  now = new Date(),
): Promise<ProductDataQuality[]> {
  if (projectIds.length === 0) return []
  const params = {
    org: orgId,
    projects: projectIds,
    day: toClickHouseTime(new Date(now.getTime() - DAY)),
    twoDays: toClickHouseTime(new Date(now.getTime() - 2 * DAY)),
    week: toClickHouseTime(new Date(now.getTime() - 7 * DAY)),
    month: toClickHouseTime(new Date(now.getTime() - 30 * DAY)),
  }
  const volume = await volumes(client, params)
  const mods = new Map(
    volume
      .map((v) => [v.project, sampleModulo(Number(v.events))] as const)
      .filter(([, mod]) => mod > 1),
  )
  const [kinds, delay, copies, tests, missing, dropped] = await Promise.all([
    coverage(client, params),
    delays(client, params),
    duplicates(client, params, mods),
    testData(client, params, mods),
    missingProperties(client, params, mods),
    leftOut(client, params),
  ])

  const out = new Map<string, ProductDataQuality>(
    projectIds.map((id) => [
      id,
      {
        projectId: id,
        coverage: emptyCoverage(),
        delay: emptyDelay(),
        duplicates: 0,
        sampled: 1 / (mods.get(id) ?? 1),
        testData: [],
        missing: [],
        leftOut: [],
      },
    ]),
  )
  for (const row of kinds) {
    const q = out.get(row.project)
    if (!q) continue
    q.coverage[row.kind] = {
      items: Number(row.items),
      last: row.last && !row.last.startsWith('1970') ? new Date(row.last) : null,
    }
  }
  for (const row of delay) {
    const q = out.get(row.project)
    if (!q) continue
    q.delay = {
      events: Number(row.events),
      sentP50: seconds(row.sent_p50),
      sentP95: seconds(row.sent_p95),
      late: Number(row.late),
      future: Number(row.future),
      queueP50: seconds(row.queue_p50),
      queueP95: seconds(row.queue_p95),
    }
  }
  for (const row of copies) {
    const q = out.get(row.project)
    if (q) q.duplicates = Number(row.copies) * (mods.get(row.project) ?? 1)
  }
  for (const row of tests) {
    out.get(row.project)?.testData.push({
      where: row.where,
      value: row.value,
      items: Number(row.items),
    })
  }
  for (const row of missing) {
    out.get(row.project)?.missing.push({
      event: row.event,
      property: row.property,
      before: Number(row.before),
      now: Number(row.now),
    })
  }
  for (const row of dropped) {
    out.get(row.project)?.leftOut.push({
      kind: row.what,
      reason: row.reason,
      items: Number(row.items),
    })
  }
  return projectIds.map((id) => out.get(id) as ProductDataQuality)
}

/** Events per hour of one product over the day before, for the "stopped together" check. */
export interface EventRhythm {
  orgId: string
  projectId: string
  /** Events in the 24 hours before the last hour. */
  events: number
  /** Of those 24 hours, how many had at least one event. */
  hours: number
}

/**
 * Every product's rhythm over the 24 hours before the last hour, read once an
 * hour by the worker: a product counts as steady when it sends in almost
 * every hour, so its silence means something.
 */
export async function eventRhythms(
  client: ClickHouseClient,
  now = new Date(),
): Promise<EventRhythm[]> {
  const end = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000)
  const start = new Date(end.getTime() - DAY)
  const result = await rows<{ org: string; project: string; events: string; hours: string }>(
    client,
    `
    SELECT toString(org_id) AS org, toString(project_id) AS project,
      count() AS events, uniqExact(toStartOfHour(received_at)) AS hours
    FROM events
    WHERE timestamp >= {from:DateTime64(3, 'UTC')} - INTERVAL 1 DAY
      AND received_at >= {from:DateTime64(3, 'UTC')} AND received_at < {to:DateTime64(3, 'UTC')}
    GROUP BY org_id, project_id`,
    { from: toClickHouseTime(start), to: toClickHouseTime(end) },
  )
  return result.map((r) => ({
    orgId: r.org,
    projectId: r.project,
    events: Number(r.events),
    hours: Number(r.hours),
  }))
}
