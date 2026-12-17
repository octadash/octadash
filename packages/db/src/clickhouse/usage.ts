import type { ClickHouseClient } from '@clickhouse/client'
import type { SegmentFilter } from '../segments'
import { type Bucket, bucketSql, ISO_TIMES } from './buckets'
import { toClickHouseTime } from './events'
import { IN_SEGMENT, segmentParams } from './segments'

/**
 * Product usage queries over `events`. A product event is any event but page
 * views; a person is the id the app gave them (kept as a hash), else the
 * visitor hash of the day. Bots are left out. Every query takes the
 * organization and a list of products, so All products, a group and one
 * product are the same query.
 */

export interface UsageScope {
  orgId: string
  projectIds: string[]
  /** Only these sources; empty or left out, every source. */
  sourceIds?: string[]
  from: Date
  to: Date
  /** IANA zone that days and weeks follow. Default UTC. */
  timeZone?: string
  /**
   * Only actions with this `client` (web, ios, api...); '' for those that do
   * not say; null or left out, every client.
   */
  client?: string | null
  /** Only the people of this segment; null or left out, everyone. */
  segment?: SegmentFilter | null
}

/** A key event of a product, as `has()` reads it: "<project id>:<event>". */
export type KeyEventRef = { projectId: string; event: string }

const PERSON = `if(distinct_id != '', distinct_id, visitor_id)`
const PRODUCT_EVENT = `event NOT IN ('$pageview', '$pageleave', '$screen', '$web_vitals', '$autocapture', '$rageclick', '$dead_click') AND is_bot = 0`
/** `client`, the property every product uses for where the person did the action. */
export const CLIENT_OF = `JSONExtractString(properties, 'client')`
const ANY_CLIENT = '*'
const IN_SOURCES = `(empty({sources:Array(UUID)}) OR source_id IN {sources:Array(UUID)})
  AND ({client:String} = '${ANY_CLIENT}' OR ${CLIENT_OF} = {client:String})
  AND ${IN_SEGMENT}`
const IN_SCOPE = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)} AND ${IN_SOURCES}
  AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}`
const IS_KEY = `has({keys:Array(String)}, concat(toString(project_id), ':', event))`
/**
 * Which events are sign-ups: the known names, except in the products that
 * chose their own event, where only that one counts.
 */
export interface SignupEvents {
  names: string[]
  custom: KeyEventRef[]
}

const IS_SIGNUP = `if(has({signupProjects:Array(String)}, toString(project_id)),
  has({signupRefs:Array(String)}, concat(toString(project_id), ':', event)),
  event IN {signups:Array(String)})`

const keyRefs = (keys: KeyEventRef[]) => keys.map((k) => `${k.projectId}:${k.event}`)

const signupParams = (signups: SignupEvents) => ({
  signups: signups.names,
  signupProjects: signups.custom.map((c) => c.projectId),
  signupRefs: keyRefs(signups.custom),
})

function params(scope: UsageScope) {
  return {
    org: scope.orgId,
    projects: scope.projectIds,
    sources: scope.sourceIds ?? [],
    from: toClickHouseTime(scope.from),
    to: toClickHouseTime(scope.to),
    tz: scope.timeZone ?? 'UTC',
    client: clientParam(scope.client),
    ...segmentParams(scope.segment),
  }
}

/** The `client` query parameter: '*' for every client. */
export function clientParam(value: string | null | undefined): string {
  return value === null || value === undefined ? ANY_CLIENT : value
}

export interface UsageTotals {
  /** People who did anything but view a page. */
  active: number
  signups: number
  keyEvents: number
}

const NO_TOTALS: UsageTotals = { active: 0, signups: 0, keyEvents: 0 }

/** Active people, sign-ups and key events of a period. */
export async function usageTotals(
  client: ClickHouseClient,
  scope: UsageScope,
  signups: SignupEvents,
  keys: KeyEventRef[],
): Promise<UsageTotals> {
  if (scope.projectIds.length === 0) return NO_TOTALS
  const result = await client.query({
    query: `SELECT uniqIf(${PERSON}, ${PERSON} != '') AS active,
        countIf(${IS_SIGNUP}) AS signups, countIf(${IS_KEY}) AS key_events
      FROM events WHERE ${IN_SCOPE} AND ${PRODUCT_EVENT}`,
    query_params: { ...params(scope), ...signupParams(signups), keys: keyRefs(keys) },
    format: 'JSONEachRow',
  })
  const [row] = await result.json<{ active: string; signups: string; key_events: string }>()
  return {
    active: Number(row?.active ?? 0),
    signups: Number(row?.signups ?? 0),
    keyEvents: Number(row?.key_events ?? 0),
  }
}

/** Sign-ups per product in a period, for the Overview's table. */
export async function signupsByProduct(
  client: ClickHouseClient,
  scope: UsageScope,
  signups: SignupEvents,
): Promise<Map<string, number>> {
  if (scope.projectIds.length === 0) return new Map()
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, count() AS signups
      FROM events WHERE ${IN_SCOPE} AND ${PRODUCT_EVENT} AND ${IS_SIGNUP}
      GROUP BY project`,
    query_params: { ...params(scope), ...signupParams(signups) },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ project: string; signups: string }>()
  return new Map(rows.map((r) => [r.project, Number(r.signups)]))
}

export interface UsagePoint extends UsageTotals {
  at: Date
}

/** The totals per hour or day, empty buckets filled; days follow the scope's zone. */
export async function usageSeries(
  client: ClickHouseClient,
  scope: UsageScope,
  bucket: Bucket,
  signups: SignupEvents,
  keys: KeyEventRef[],
): Promise<UsagePoint[]> {
  if (scope.projectIds.length === 0) return []
  const { start, step } = bucketSql(bucket)
  const result = await client.query({
    query: `
      SELECT ${start}(timestamp, {tz:String}) AS at,
        uniqIf(${PERSON}, ${PERSON} != '') AS active,
        countIf(${IS_SIGNUP}) AS signups, countIf(${IS_KEY}) AS key_events
      FROM events WHERE ${IN_SCOPE} AND ${PRODUCT_EVENT}
      GROUP BY at
      ORDER BY at
      WITH FILL
        FROM ${start}(toDateTime({from:DateTime64(3, 'UTC')}, 'UTC'), {tz:String})
        TO toDateTime({to:DateTime64(3, 'UTC')}, 'UTC')
        STEP ${step}`,
    query_params: { ...params(scope), ...signupParams(signups), keys: keyRefs(keys) },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    at: string
    active: string
    signups: string
    key_events: string
  }>()
  return rows.map((row) => ({
    at: new Date(row.at),
    active: Number(row.active),
    signups: Number(row.signups),
    keyEvents: Number(row.key_events),
  }))
}

/**
 * The totals and the series of one scope in a single pass over its events,
 * for the Usage page that shows both. The totals merge the buckets' states,
 * so each person counts once over the period, as in `usageTotals`.
 */
export async function usageTotalsAndSeries(
  client: ClickHouseClient,
  scope: UsageScope,
  bucket: Bucket,
  signups: SignupEvents,
  keys: KeyEventRef[],
): Promise<{ totals: UsageTotals; series: UsagePoint[] }> {
  if (scope.projectIds.length === 0) return { totals: NO_TOTALS, series: [] }
  const { start, step } = bucketSql(bucket)
  const result = await client.query({
    query: `
      SELECT at, finalizeAggregation(seen) AS active, signups, key_events,
        uniqMerge(seen) OVER () AS all_active,
        sum(signups) OVER () AS all_signups,
        sum(key_events) OVER () AS all_key_events
      FROM (
        SELECT ${start}(timestamp, {tz:String}) AS at,
          uniqStateIf(${PERSON}, ${PERSON} != '') AS seen,
          countIf(${IS_SIGNUP}) AS signups, countIf(${IS_KEY}) AS key_events
        FROM events WHERE ${IN_SCOPE} AND ${PRODUCT_EVENT}
        GROUP BY at
      )
      ORDER BY at
      WITH FILL
        FROM ${start}(toDateTime({from:DateTime64(3, 'UTC')}, 'UTC'), {tz:String})
        TO toDateTime({to:DateTime64(3, 'UTC')}, 'UTC')
        STEP ${step}`,
    query_params: { ...params(scope), ...signupParams(signups), keys: keyRefs(keys) },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    at: string
    active: string
    signups: string
    key_events: string
    all_active: string
    all_signups: string
    all_key_events: string
  }>()
  // Rows WITH FILL added carry zeros, also in the window columns.
  const most = (pick: (row: (typeof rows)[number]) => string) =>
    rows.reduce((max, row) => Math.max(max, Number(pick(row))), 0)
  return {
    totals: {
      active: most((r) => r.all_active),
      signups: most((r) => r.all_signups),
      keyEvents: most((r) => r.all_key_events),
    },
    series: rows.map((row) => ({
      at: new Date(row.at),
      active: Number(row.active),
      signups: Number(row.signups),
      keyEvents: Number(row.key_events),
    })),
  }
}

export interface UsageEventRow {
  projectId: string
  event: string
  count: number
  people: number
  /** The count in each baseline period, in the order given. */
  baseline: number[]
  /** The newest one in the period. */
  last: Date | null
  /** The sources that sent it in the period. */
  sourceIds: string[]
}

/**
 * Each event the products sent in a period, with its people and its count in
 * earlier periods of the same length (the baselines), from which the list
 * reads what is normal. Events named by the SDKs (`$...`) are left out.
 */
export async function usageEvents(
  client: ClickHouseClient,
  scope: UsageScope,
  baselines: { from: Date; to: Date }[] = [],
  limit = 200,
): Promise<UsageEventRow[]> {
  if (scope.projectIds.length === 0) return []
  const earliest = new Date(
    Math.min(scope.from.getTime(), ...baselines.map((b) => b.from.getTime())),
  )
  const inPeriod = `timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}`
  const baselineSql = baselines
    .map(
      (_, i) =>
        `countIf(timestamp >= {b${i}from:DateTime64(3, 'UTC')} AND timestamp < {b${i}to:DateTime64(3, 'UTC')}) AS b${i}`,
    )
    .join(', ')
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, event,
        countIf(${inPeriod}) AS count,
        uniqIf(${PERSON}, ${inPeriod} AND ${PERSON} != '') AS people,
        maxIf(timestamp, ${inPeriod}) AS last,
        groupUniqArrayIf(8)(toString(source_id), ${inPeriod}) AS sources
        ${baselineSql ? `, ${baselineSql}` : ''}
      FROM events
      WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)} AND ${IN_SOURCES}
        AND timestamp >= {earliest:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}
        AND ${PRODUCT_EVENT} AND NOT startsWith(event, '$')
      GROUP BY project_id, event
      ORDER BY count DESC, event
      LIMIT {limit:UInt32}`,
    query_params: {
      ...params(scope),
      earliest: toClickHouseTime(earliest),
      limit,
      ...Object.fromEntries(
        baselines.flatMap((b, i) => [
          [`b${i}from`, toClickHouseTime(b.from)],
          [`b${i}to`, toClickHouseTime(b.to)],
        ]),
      ),
    },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string> & { sources?: string[] }>()
  return rows.map((row) => ({
    sourceIds: row.sources ?? [],
    projectId: row.project ?? '',
    event: row.event ?? '',
    count: Number(row.count ?? 0),
    people: Number(row.people ?? 0),
    baseline: baselines.map((_, i) => Number(row[`b${i}`] ?? 0)),
    last: Number(row.count ?? 0) > 0 && row.last ? new Date(row.last) : null,
  }))
}

export interface CameBack {
  /** People who signed up in the week before the period. */
  people: number
  /** Of them, the ones who did anything in their second week. */
  returned: number
}

/**
 * "Came back week 1": of the people who signed up 7 days before the period,
 * how many did anything 7 to 14 days after signing up. Needs the app to tie
 * events to a person (identify); a visitor hash changes every day.
 */
export async function cameBackWeek1(
  client: ClickHouseClient,
  scope: UsageScope,
  signups: SignupEvents,
): Promise<CameBack> {
  if (scope.projectIds.length === 0) return { people: 0, returned: 0 }
  const WEEK = 7 * 86_400_000
  const result = await client.query({
    query: `
      WITH signed AS (
        SELECT project_id, ${PERSON} AS p, min(timestamp) AS t
        FROM events
        WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)} AND ${IN_SOURCES}
          AND timestamp >= {sfrom:DateTime64(3, 'UTC')} AND timestamp < {sto:DateTime64(3, 'UTC')}
          AND ${IS_SIGNUP} AND distinct_id != '' AND is_bot = 0
        GROUP BY project_id, p
      )
      SELECT count() AS people, sum(back) AS returned FROM (
        SELECT s.project_id, s.p,
          max(e.timestamp >= s.t + INTERVAL 7 DAY AND e.timestamp < s.t + INTERVAL 14 DAY) AS back
        FROM signed AS s
        LEFT JOIN (
          SELECT project_id, ${PERSON} AS p, timestamp FROM events
          WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)} AND ${IN_SOURCES}
            AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {eto:DateTime64(3, 'UTC')}
            AND ${PRODUCT_EVENT} AND distinct_id != ''
        ) AS e ON e.project_id = s.project_id AND e.p = s.p
        GROUP BY s.project_id, s.p
      )`,
    query_params: {
      ...params(scope),
      ...signupParams(signups),
      sfrom: toClickHouseTime(new Date(scope.from.getTime() - WEEK)),
      sto: toClickHouseTime(new Date(scope.to.getTime() - WEEK)),
      eto: toClickHouseTime(new Date(scope.to.getTime() + WEEK)),
    },
    clickhouse_settings: { join_use_nulls: 0 },
    format: 'JSONEachRow',
  })
  const [row] = await result.json<{ people: string; returned: string | null }>()
  return { people: Number(row?.people ?? 0), returned: Number(row?.returned ?? 0) }
}

export interface Cohort {
  /** Monday the people signed up in, in the scope's zone (YYYY-MM-DD). */
  week: string
  people: number
  /** People active in week 0, 1, 2…; week 0 is everyone. */
  active: number[]
}

/**
 * "Who comes back": people by the week they signed up, and how many did
 * anything in each week after. Covers the whole weeks among the last `weeks`
 * up to the scope's end.
 */
export async function retentionCohorts(
  client: ClickHouseClient,
  scope: Omit<UsageScope, 'from'>,
  signups: SignupEvents,
  weeks = 6,
): Promise<Cohort[]> {
  if (scope.projectIds.length === 0) return []
  const since = new Date(scope.to.getTime() - weeks * 7 * 86_400_000)
  const result = await client.query({
    query: `
      WITH signed AS (
        SELECT project_id, ${PERSON} AS p,
          toStartOfWeek(min(timestamp), 1, {tz:String}) AS w
        FROM events
        WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)} AND ${IN_SOURCES}
          AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}
          AND ${IS_SIGNUP} AND distinct_id != '' AND is_bot = 0
        GROUP BY project_id, p
        -- The first week is cut by the start of the range: only whole weeks.
        HAVING w > toStartOfWeek(toDateTime({from:DateTime64(3, 'UTC')}, 'UTC'), 1, {tz:String})
      )
      SELECT toString(s.w) AS week,
        dateDiff('week', s.w, toStartOfWeek(e.timestamp, 1, {tz:String})) AS k,
        uniqExact(s.project_id, s.p) AS n
      FROM signed AS s
      INNER JOIN (
        SELECT project_id, ${PERSON} AS p, timestamp FROM events
        WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)} AND ${IN_SOURCES}
          AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}
          AND ${PRODUCT_EVENT} AND distinct_id != ''
      ) AS e ON e.project_id = s.project_id AND e.p = s.p
      GROUP BY week, k
      HAVING k >= 0 AND k < {weeks:UInt8}
      ORDER BY week, k`,
    query_params: { ...params({ ...scope, from: since }), ...signupParams(signups), weeks },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ week: string; k: string; n: string }>()
  const cohorts = new Map<string, number[]>()
  for (const row of rows) {
    const active = cohorts.get(row.week) ?? []
    active[Number(row.k)] = Number(row.n)
    cohorts.set(row.week, active)
  }
  return [...cohorts.entries()].map(([week, active]) => {
    const filled = Array.from({ length: active.length }, (_, i) => active[i] ?? 0)
    return { week, people: filled[0] ?? 0, active: filled }
  })
}

/**
 * People who reached each step of a funnel, in order, within `windowDays` of
 * their first step (ClickHouse's windowFunnel). Step 1 counts everyone who
 * did it in the period.
 */
export async function funnelSteps(
  client: ClickHouseClient,
  scope: UsageScope,
  steps: string[],
  windowDays: number,
): Promise<number[]> {
  if (scope.projectIds.length === 0 || steps.length === 0) return steps.map(() => 0)
  const conditions = steps.map((_, i) => `event = {s${i}:String}`).join(', ')
  const result = await client.query({
    query: `SELECT level, count() AS n FROM (
        SELECT ${PERSON} AS p,
          windowFunnel({window:UInt64})(toDateTime(timestamp), ${conditions}) AS level
        FROM events
        WHERE ${IN_SCOPE} AND event IN {steps:Array(String)} AND is_bot = 0
        GROUP BY project_id, p
        HAVING p != ''
      )
      GROUP BY level`,
    query_params: {
      ...params(scope),
      steps,
      window: Math.max(1, Math.round(windowDays * 86_400)),
      ...Object.fromEntries(steps.map((s, i) => [`s${i}`, s])),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ level: string; n: string }>()
  return steps.map((_, i) =>
    rows.filter((r) => Number(r.level) >= i + 1).reduce((sum, r) => sum + Number(r.n), 0),
  )
}

export interface KeyEventRate {
  orgId: string
  projectId: string
  event: string
  /** The newest one in the last 8 days. */
  last: Date | null
  /** Per hour at this time of day: the same hour on each of the last 7 days, averaged. */
  normal: number
  /**
   * On how many of those 7 days at least one arrived in that hour. A burst on
   * one day says nothing about the next: a rare event (a few a week, at any
   * hour) has a normal above zero only where it happened to fall.
   */
  daysSeen: number
}

const DAY_S = 86_400
const HALF_HOUR_S = 1_800

/** When each key event last arrived and how often it normally does at this hour. */
export async function keyEventRates(
  client: ClickHouseClient,
  keys: (KeyEventRef & { orgId: string })[],
  at: Date,
): Promise<KeyEventRate[]> {
  if (keys.length === 0) return []
  const offset = `(toUnixTimestamp({at:DateTime64(3, 'UTC')}) - toUnixTimestamp(timestamp)) % ${DAY_S}`
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, event,
        max(timestamp) AS last,
        countIf(timestamp < {until:DateTime64(3, 'UTC')}
          AND (${offset} <= ${HALF_HOUR_S} OR ${offset} >= ${DAY_S - HALF_HOUR_S})) AS before,
        uniqExactIf(
          intDiv(toUnixTimestamp({at:DateTime64(3, 'UTC')}) - toUnixTimestamp(timestamp) + ${DAY_S / 2}, ${DAY_S}),
          timestamp < {until:DateTime64(3, 'UTC')}
            AND (${offset} <= ${HALF_HOUR_S} OR ${offset} >= ${DAY_S - HALF_HOUR_S})) AS days
      FROM events
      WHERE org_id IN {orgs:Array(UUID)} AND project_id IN {projects:Array(UUID)}
        AND ${IS_KEY} AND is_bot = 0
        AND timestamp >= {since:DateTime64(3, 'UTC')} AND timestamp <= {at:DateTime64(3, 'UTC')}
      GROUP BY project_id, event`,
    query_params: {
      orgs: [...new Set(keys.map((k) => k.orgId))],
      projects: [...new Set(keys.map((k) => k.projectId))],
      keys: keyRefs(keys),
      at: toClickHouseTime(at),
      since: toClickHouseTime(new Date(at.getTime() - (7 * DAY_S + HALF_HOUR_S) * 1000)),
      until: toClickHouseTime(new Date(at.getTime() - (DAY_S - HALF_HOUR_S) * 1000)),
    },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    event: string
    last: string
    before: string
    days: string
  }>()
  return keys.map((k) => {
    const row = rows.find((r) => r.project === k.projectId && r.event === k.event)
    return {
      orgId: k.orgId,
      projectId: k.projectId,
      event: k.event,
      last: row ? new Date(row.last) : null,
      normal: Number(row?.before ?? 0) / 7,
      daysSeen: Number(row?.days ?? 0),
    }
  })
}

/** The newest product event of one source in the last day: Set up Product usage waits for it. */
export async function lastUsageEvent(
  client: ClickHouseClient,
  orgId: string,
  projectId: string,
  sourceId: string,
): Promise<{ at: Date; event: string } | null> {
  const result = await client.query({
    query: `SELECT timestamp AS at, event
      FROM events
      WHERE org_id = {org:UUID} AND project_id = {project:UUID} AND source_id = {source:UUID}
        AND timestamp >= now() - INTERVAL 1 DAY AND ${PRODUCT_EVENT} AND NOT startsWith(event, '$')
      ORDER BY timestamp DESC
      LIMIT 1`,
    query_params: { org: orgId, project: projectId, source: sourceId },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const [row] = await result.json<{ at: string; event: string }>()
  return row ? { at: new Date(row.at), event: row.event } : null
}

/** What "Sign-ups dropped" reads for one product: the last 24 hours and what they usually have. */
export interface SignupNormal {
  orgId: string
  projectId: string
  /** Sign-ups in the last 24 hours. */
  last24h: number
  /** Sign-ups in the 7 days before them: the level. */
  lastWeek: number
  /** Sign-ups in the same 24 weekday hours of each of the 4 weeks before. */
  sameHours: number
  /** Sign-ups in those 4 weeks: `sameHours` over this is the shape. */
  fourWeeks: number
  /** The oldest sign-up in the last 35 days. */
  oldest: Date
}

/**
 * Sign-ups of every product that had any in the last 35 days, all
 * organizations at once, for the Sign-ups dropped signal: the last 24 hours,
 * the 7 days before them, and the same 24 weekday hours of the 4 weeks before.
 */
export async function signupNormals(
  client: ClickHouseClient,
  at: Date,
  signups: SignupEvents,
): Promise<SignupNormal[]> {
  const ms = (days: number) => toClickHouseTime(new Date(at.getTime() - days * DAY_S * 1000))
  const result = await client.query({
    query: `SELECT toString(org_id) AS org, toString(project_id) AS project,
        countIf(timestamp >= {d1:DateTime64(3, 'UTC')}) AS last24h,
        countIf(timestamp >= {d8:DateTime64(3, 'UTC')} AND timestamp < {d1:DateTime64(3, 'UTC')})
          AS lastWeek,
        countIf(timestamp >= {d29:DateTime64(3, 'UTC')} AND timestamp < {d1:DateTime64(3, 'UTC')}
          AND (toUnixTimestamp({at:DateTime64(3, 'UTC')}) - toUnixTimestamp(timestamp))
            % ${7 * DAY_S} < ${DAY_S}) AS sameHours,
        countIf(timestamp >= {d29:DateTime64(3, 'UTC')} AND timestamp < {d1:DateTime64(3, 'UTC')})
          AS fourWeeks,
        min(timestamp) AS oldest
      FROM events
      WHERE ${IS_SIGNUP} AND is_bot = 0
        AND timestamp >= {d35:DateTime64(3, 'UTC')} AND timestamp <= {at:DateTime64(3, 'UTC')}
      GROUP BY org_id, project_id`,
    query_params: {
      ...signupParams(signups),
      at: toClickHouseTime(at),
      d1: ms(1),
      d8: ms(8),
      d29: ms(29),
      d35: ms(35),
    },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    org: string
    project: string
    last24h: string
    lastWeek: string
    sameHours: string
    fourWeeks: string
    oldest: string
  }>()
  return rows.map((r) => ({
    orgId: r.org,
    projectId: r.project,
    last24h: Number(r.last24h),
    lastWeek: Number(r.lastWeek),
    sameHours: Number(r.sameHours),
    fourWeeks: Number(r.fourWeeks),
    oldest: new Date(r.oldest),
  }))
}

export interface UsageClient {
  /** The `client` the actions said, or '' for those that did not say. */
  client: string
  count: number
  people: number
  /** Of them, how many the ingest inferred from the sender. */
  inferred: number
}

/**
 * Where the actions of the period came from: the app's own events (not page
 * views, nor the SDKs' `$...` events) by their `client`, most first. Every
 * client, whatever the scope's own `client` says, so the page can offer them.
 */
export async function usageClients(
  client: ClickHouseClient,
  scope: UsageScope,
  limit = 20,
): Promise<UsageClient[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `SELECT ${CLIENT_OF} AS client, count() AS count,
        uniqIf(${PERSON}, ${PERSON} != '') AS people,
        countIf(JSONExtractBool(properties, '$client_inferred')) AS inferred
      FROM events WHERE ${IN_SCOPE} AND ${PRODUCT_EVENT} AND NOT startsWith(event, '$')
      GROUP BY client ORDER BY count DESC, client LIMIT {limit:UInt32}`,
    query_params: { ...params({ ...scope, client: null }), limit },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    client: string
    count: string
    people: string
    inferred: string
  }>()
  return rows.map((r) => ({
    client: r.client,
    count: Number(r.count),
    people: Number(r.people),
    inferred: Number(r.inferred),
  }))
}

/** People who signed up in a period, and how many did the activation event within the window. */
export interface Activation {
  projectId: string
  signedUp: number
  activated: number
  /** Median seconds from sign-up to activation, among those who activated; null when none did. */
  medianSeconds: number | null
}

/**
 * Activation: of the people who signed up in the period (first sign-up, by the
 * app's id), how many did their product's activation event within
 * `windowDays` after it, and how long that took. Only products that chose an
 * activation event.
 */
export async function activationRates(
  client: ClickHouseClient,
  scope: UsageScope,
  signups: SignupEvents,
  activations: KeyEventRef[],
  windowDays = 7,
): Promise<Activation[]> {
  const projects = scope.projectIds.filter((id) => activations.some((a) => a.projectId === id))
  if (projects.length === 0) return []
  const result = await client.query({
    query: `
      WITH signed AS (
        SELECT project_id, distinct_id AS p, min(timestamp) AS t
        FROM events
        WHERE ${IN_SCOPE} AND ${IS_SIGNUP} AND distinct_id != '' AND is_bot = 0
        GROUP BY project_id, p
      )
      SELECT toString(project_id) AS project, count() AS signed,
        countIf(took >= 0) AS activated,
        quantileExactIf(0.5)(took, took >= 0) AS median
      FROM (
        SELECT s.project_id AS project_id, s.p,
          minIf(dateDiff('second', s.t, a.timestamp),
            a.timestamp >= s.t AND a.timestamp < s.t + toIntervalDay({window:UInt16})) AS m,
          countIf(a.timestamp >= s.t AND a.timestamp < s.t + toIntervalDay({window:UInt16})) AS n,
          if(n > 0, m, -1) AS took
        FROM signed AS s
        LEFT JOIN (
          SELECT project_id, distinct_id AS p, timestamp FROM events
          WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)} AND ${IN_SOURCES}
            AND timestamp >= {from:DateTime64(3, 'UTC')}
            AND timestamp < {to:DateTime64(3, 'UTC')} + toIntervalDay({window:UInt16})
            AND has({activations:Array(String)}, concat(toString(project_id), ':', event))
            AND distinct_id != '' AND is_bot = 0
        ) AS a ON a.project_id = s.project_id AND a.p = s.p
        GROUP BY s.project_id, s.p
      )
      GROUP BY project`,
    query_params: {
      ...params({ ...scope, projectIds: projects }),
      ...signupParams(signups),
      activations: keyRefs(activations),
      window: windowDays,
    },
    clickhouse_settings: { join_use_nulls: 0 },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    signed: string
    activated: string
    median: number | string | null
  }>()
  return projects.map((projectId) => {
    const row = rows.find((r) => r.project === projectId)
    const activated = Number(row?.activated ?? 0)
    return {
      projectId,
      signedUp: Number(row?.signed ?? 0),
      activated,
      medianSeconds: activated > 0 ? Math.round(Number(row?.median ?? 0)) : null,
    }
  })
}

/** Of the people active in a period (by the app's id), how many did each key event. */
export interface Adoption {
  /** Active people per product. */
  active: Map<string, number>
  events: { projectId: string; event: string; people: number }[]
}

/** Feature adoption: the share of active people who did each key event in the period. */
export async function keyEventAdoption(
  client: ClickHouseClient,
  scope: UsageScope,
  keys: KeyEventRef[],
): Promise<Adoption> {
  if (scope.projectIds.length === 0) return { active: new Map(), events: [] }
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, event, uniqExact(distinct_id) AS people,
        0 AS total
      FROM events WHERE ${IN_SCOPE} AND ${PRODUCT_EVENT} AND distinct_id != '' AND ${IS_KEY}
      GROUP BY project, event
      UNION ALL
      SELECT toString(project_id) AS project, '' AS event, 0 AS people,
        uniqExact(distinct_id) AS total
      FROM events WHERE ${IN_SCOPE} AND ${PRODUCT_EVENT} AND distinct_id != ''
      GROUP BY project`,
    query_params: { ...params(scope), keys: keyRefs(keys) },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    event: string
    people: string
    total: string
  }>()
  return {
    active: new Map(rows.filter((r) => r.event === '').map((r) => [r.project, Number(r.total)])),
    events: rows
      .filter((r) => r.event !== '')
      .map((r) => ({ projectId: r.project, event: r.event, people: Number(r.people) }))
      .sort((a, b) => b.people - a.people),
  }
}

/** People who went inactive and who came back in a period, in one product. */
export interface Lifecycle {
  /**
   * People (by the app's id) who went `inactiveDays` without a product event
   * during the period and have not come back.
   */
  wentInactive: number
  /** People active in the period whose previous event was at least `inactiveDays` earlier. */
  reactivated: number
  /** Up to 20 of each, as the hash events keep, the most recent first. */
  inactivePeople: string[]
  reactivatedPeople: string[]
}

/** How far back a person's earlier activity is looked for. */
const LOOKBACK_DAYS = 180

/**
 * Inactive and reactivated people of one product in a period: a person goes
 * inactive when `inactiveDays` pass with no product event, and is reactivated
 * when they come back after such a gap (looked for up to 180 days back).
 * Only people the app identifies (`distinct_id`): a visitor hash changes daily.
 */
export async function lifecycle(
  client: ClickHouseClient,
  scope: Omit<UsageScope, 'projectIds'> & { projectId: string },
  inactiveDays: number,
): Promise<Lifecycle> {
  const DAY = 86_400_000
  const lookFrom = new Date(scope.from.getTime() - (inactiveDays + LOOKBACK_DAYS) * DAY)
  const result = await client.query({
    query: `
      SELECT
        countIf(last >= {gone_from:DateTime64(3, 'UTC')} AND last < {gone_to:DateTime64(3, 'UTC')}) AS went,
        countIf(back) AS reactivated,
        arraySlice(arrayReverseSort(x -> x.2, groupArrayIf((p, last),
          last >= {gone_from:DateTime64(3, 'UTC')} AND last < {gone_to:DateTime64(3, 'UTC')})), 1, 20) AS went_people,
        arraySlice(arrayReverseSort(x -> x.2, groupArrayIf((p, first_in), back)), 1, 20) AS back_people
      FROM (
        SELECT distinct_id AS p, max(timestamp) AS last,
          minIf(timestamp, timestamp >= {from:DateTime64(3, 'UTC')}) AS first_in,
          maxIf(timestamp, timestamp < {from:DateTime64(3, 'UTC')}) AS last_before,
          countIf(timestamp >= {from:DateTime64(3, 'UTC')}) > 0
            AND countIf(timestamp < {from:DateTime64(3, 'UTC')}) > 0
            AND dateDiff('second', last_before, first_in) >= {gap:UInt32} AS back
        FROM events
        WHERE org_id = {org:UUID} AND project_id = {project:UUID} AND ${IN_SOURCES}
          AND timestamp >= {look:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}
          AND ${PRODUCT_EVENT} AND distinct_id != ''
        GROUP BY p
      )`,
    query_params: {
      ...params({ ...scope, projectIds: [scope.projectId] }),
      project: scope.projectId,
      look: toClickHouseTime(lookFrom),
      gone_from: toClickHouseTime(new Date(scope.from.getTime() - inactiveDays * DAY)),
      gone_to: toClickHouseTime(new Date(scope.to.getTime() - inactiveDays * DAY)),
      gap: inactiveDays * 86_400,
    },
    format: 'JSONEachRow',
  })
  const [row] = await result.json<{
    went: string
    reactivated: string
    went_people: [string, string][]
    back_people: [string, string][]
  }>()
  return {
    wentInactive: Number(row?.went ?? 0),
    reactivated: Number(row?.reactivated ?? 0),
    inactivePeople: (row?.went_people ?? []).map(([p]) => p),
    reactivatedPeople: (row?.back_people ?? []).map(([p]) => p),
  }
}

/** One product's people who went inactive, this week and in each of the 4 weeks before. */
export interface InactiveWeeks {
  orgId: string
  projectId: string
  inactiveDays: number
  /** [this week, 1 week ago, ... 4 weeks ago]. */
  weeks: number[]
}

/**
 * For the "People going inactive" signal: per product, how many times a
 * person went `inactiveDays` without a product event, by the week it
 * happened, over the last five weeks (week 0 ends at `at`).
 */
export async function inactiveWeeks(
  client: ClickHouseClient,
  products: { orgId: string; projectId: string; inactiveDays: number }[],
  at: Date,
): Promise<InactiveWeeks[]> {
  if (products.length === 0) return []
  const DAY = 86_400_000
  const longest = Math.max(...products.map((p) => p.inactiveDays))
  // Per person, the days with a product event; each day followed by a gap
  // longer than the product's inactive days (or by nothing) made them
  // inactive that many days later, even if they came back since.
  const result = await client.query({
    query: `
      SELECT project, intDiv(dateDiff('day', became, toDate({at:DateTime64(3, 'UTC')})), 7) AS week,
        count() AS n
      FROM (
        SELECT toString(project_id) AS project, distinct_id AS p,
          {days:Array(UInt16)}[indexOf({projects:Array(String)}, toString(project_id))] AS gap,
          arraySort(groupUniqArray(toDate(timestamp))) AS d,
          arrayFilter((x, i) -> i = length(d) OR dateDiff('day', x, d[i + 1]) > gap,
            d, arrayEnumerate(d)) AS lasts
        FROM events
        WHERE org_id IN {orgs:Array(UUID)} AND has({projects:Array(String)}, toString(project_id))
          AND timestamp >= {since:DateTime64(3, 'UTC')} AND timestamp < {at:DateTime64(3, 'UTC')}
          AND ${PRODUCT_EVENT} AND distinct_id != ''
        GROUP BY project, p
      )
      ARRAY JOIN arrayMap(x -> x + gap, lasts) AS became
      WHERE became <= toDate({at:DateTime64(3, 'UTC')})
        AND became > toDate({at:DateTime64(3, 'UTC')}) - 35
      GROUP BY project, week`,
    query_params: {
      orgs: [...new Set(products.map((p) => p.orgId))],
      projects: products.map((p) => p.projectId),
      days: products.map((p) => p.inactiveDays),
      at: toClickHouseTime(at),
      since: toClickHouseTime(new Date(at.getTime() - (35 + longest) * DAY)),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ project: string; week: string; n: string }>()
  return products.map((p) => ({
    ...p,
    weeks: [0, 1, 2, 3, 4].map((w) =>
      Number(rows.find((r) => r.project === p.projectId && Number(r.week) === w)?.n ?? 0),
    ),
  }))
}

export interface SignupsAround {
  /** Sign-ups in the window. */
  now: number
  /** The same window on each of the days before, newest first. */
  before: number[]
}

/**
 * Sign-ups of one product in a window, and in the same window on each of the
 * `days` days before: what "Deploy and fewer sign-ups" compares.
 */
export async function signupsAround(
  client: ClickHouseClient,
  ids: { orgId: string; projectId: string },
  window: { from: Date; to: Date },
  signups: SignupEvents,
  days = 7,
): Promise<SignupsAround> {
  const day = DAY_S * 1000
  const shifts = Array.from({ length: days + 1 }, (_, k) => k)
  const result = await client.query({
    query: `SELECT ${shifts
      .map(
        (k) =>
          `countIf(timestamp >= {from${k}:DateTime64(3, 'UTC')} AND timestamp < {to${k}:DateTime64(3, 'UTC')}) AS w${k}`,
      )
      .join(', ')}
      FROM events
      WHERE org_id = {org:UUID} AND project_id = {project:UUID}
        AND ${IS_SIGNUP} AND is_bot = 0
        AND timestamp >= {from${days}:DateTime64(3, 'UTC')} AND timestamp < {to0:DateTime64(3, 'UTC')}`,
    query_params: {
      ...signupParams(signups),
      org: ids.orgId,
      project: ids.projectId,
      ...Object.fromEntries(
        shifts.flatMap((k) => [
          [`from${k}`, toClickHouseTime(new Date(window.from.getTime() - k * day))],
          [`to${k}`, toClickHouseTime(new Date(window.to.getTime() - k * day))],
        ]),
      ),
    },
    format: 'JSONEachRow',
  })
  const [row] = await result.json<Record<string, string>>()
  const count = (k: number) => Number(row?.[`w${k}`] ?? 0)
  return { now: count(0), before: shifts.slice(1).map(count) }
}

export interface SignupTraffic {
  orgId: string
  projectId: string
  /** Sign-ups and page views in the last `span` hours. */
  signups: number
  views: number
  /** The same hours on the 7 days before, added up. */
  signupsBefore: number
  viewsBefore: number
}

/**
 * For every product that had sign-ups in the same hours of the 7 days before:
 * its sign-ups and page views of the last `span` hours and of those hours, for
 * "Visits but no sign-ups".
 */
export async function signupTraffic(
  client: ClickHouseClient,
  at: Date,
  spanHours: number,
  signups: SignupEvents,
): Promise<SignupTraffic[]> {
  const span = Math.round(spanHours * 3600)
  const result = await client.query({
    query: `
      WITH toUnixTimestamp({at:DateTime64(3, 'UTC')}) - toUnixTimestamp(timestamp) AS ago,
        ago < ${span} AS is_now,
        ago >= ${DAY_S} AND ago % ${DAY_S} < ${span} AS is_usual,
        event IN ('$pageview', '$screen') AS is_view
      SELECT toString(org_id) AS org, toString(project_id) AS project,
        countIf(${IS_SIGNUP} AND is_now) AS signups,
        countIf(is_view AND is_now) AS views,
        countIf(${IS_SIGNUP} AND is_usual) AS signups_before,
        countIf(is_view AND is_usual) AS views_before
      FROM events
      WHERE is_bot = 0
        AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp <= {at:DateTime64(3, 'UTC')}
      GROUP BY org_id, project_id
      HAVING signups_before > 0`,
    query_params: {
      ...signupParams(signups),
      at: toClickHouseTime(at),
      from: toClickHouseTime(new Date(at.getTime() - (7 * DAY_S + span) * 1000)),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string>>()
  return rows.map((r) => ({
    orgId: r.org as string,
    projectId: r.project as string,
    signups: Number(r.signups),
    views: Number(r.views),
    signupsBefore: Number(r.signups_before),
    viewsBefore: Number(r.views_before),
  }))
}

export interface Stickiness {
  /** Average people per day over the period. */
  daily: number
  /** Average people per 7 days, over the whole weeks of the period. */
  weekly: number
  /** People over the whole period. */
  monthly: number
}

/**
 * Stickiness: how often the people of a period come. DAU/MAU is `daily /
 * monthly`; a product people use every day is near 1, one they open once a
 * month near 1/30. Days of the period with no one count as 0.
 */
export async function stickiness(client: ClickHouseClient, scope: UsageScope): Promise<Stickiness> {
  if (scope.projectIds.length === 0) return { daily: 0, weekly: 0, monthly: 0 }
  const days = Math.max(1, Math.round((scope.to.getTime() - scope.from.getTime()) / 86_400_000))
  const weeks = Math.max(1, Math.floor(days / 7))
  const result = await client.query({
    query: `
      WITH base AS (
        SELECT ${PERSON} AS p, timestamp FROM events
        WHERE ${IN_SCOPE} AND ${PRODUCT_EVENT} AND ${PERSON} != ''
      )
      SELECT
        (SELECT sum(n) FROM (SELECT uniqExact(p) AS n FROM base
          GROUP BY toDate(timestamp, {tz:String}))) / {days:UInt32} AS daily,
        (SELECT sum(n) FROM (SELECT uniqExact(p) AS n FROM base
          WHERE timestamp >= {to:DateTime64(3, 'UTC')} - toIntervalDay({weeks:UInt32} * 7)
          GROUP BY intDiv(dateDiff('day', timestamp, {to:DateTime64(3, 'UTC')}), 7))) / {weeks:UInt32} AS weekly,
        (SELECT uniqExact(p) FROM base) AS monthly`,
    query_params: { ...params(scope), days, weeks },
    format: 'JSONEachRow',
  })
  const [row] = await result.json<{ daily: number; weekly: number; monthly: string }>()
  return {
    daily: Number(row?.daily ?? 0),
    weekly: Number(row?.weekly ?? 0),
    monthly: Number(row?.monthly ?? 0),
  }
}

export interface UserPath {
  /** The events after (or before) the starting one, nearest first; repeats in a row count once. */
  steps: string[]
  people: number
}

/**
 * User journeys: from each person's first `event` in the period, the next
 * `depth` different events they did (or, with `before`, the ones that led to
 * it), and how many people took each path. Page views count, under their path.
 */
export async function userPaths(
  client: ClickHouseClient,
  scope: UsageScope,
  event: string,
  options: { before?: boolean; depth?: number; limit?: number } = {},
): Promise<{ started: number; paths: UserPath[] }> {
  if (scope.projectIds.length === 0) return { started: 0, paths: [] }
  const depth = Math.min(5, Math.max(1, options.depth ?? 3))
  const step = `if(event IN ('$pageview', '$screen'),
    concat(event, ' ', coalesce(nullIf(JSONExtractString(properties, '$pathname'), ''),
      nullIf(JSONExtractString(properties, '$screen_name'), ''), '')), event)`
  const result = await client.query({
    query: `
      WITH per AS (
        SELECT project_id, ${PERSON} AS p,
          arrayMap(x -> x.2, arraySort(x -> x.1, groupArray((timestamp, ${step}, event)))) AS names,
          arrayMap(x -> x.3, arraySort(x -> x.1, groupArray((timestamp, ${step}, event)))) AS raw
        FROM events
        WHERE ${IN_SCOPE} AND is_bot = 0 AND event NOT IN ('$pageleave', '$web_vitals', '$autocapture', '$rageclick', '$dead_click')
        GROUP BY project_id, p
        HAVING p != '' AND has(raw, {event:String})
      ),
      cut AS (
        SELECT p,
          indexOf(raw, {event:String}) AS at,
          if({before:Bool},
            arrayReverse(arraySlice(names, 1, at - 1)),
            arraySlice(names, at + 1)) AS rest
        FROM per
      ),
      deduped AS (
        SELECT p, arraySlice(arrayFilter((x, i) -> i = 1 OR x != rest[i - 1], rest,
          arrayEnumerate(rest)), 1, {depth:UInt8}) AS steps
        FROM cut
      )
      SELECT steps, count() AS people, (SELECT count() FROM deduped) AS started
      FROM deduped
      GROUP BY steps
      ORDER BY people DESC, steps
      LIMIT {limit:UInt32}`,
    query_params: {
      ...params(scope),
      event,
      before: Boolean(options.before),
      depth,
      limit: options.limit ?? 20,
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ steps: string[]; people: string; started: string }>()
  return {
    started: Number(rows[0]?.started ?? 0),
    paths: rows.map((r) => ({ steps: r.steps, people: Number(r.people) })),
  }
}

/**
 * A North Star week by week: the people who did the event (or how many times
 * it happened) in each of the last `weeks` weeks of 7 days up to `scope.to`,
 * oldest first. Only one product.
 */
export async function northStarWeeks(
  client: ClickHouseClient,
  scope: Omit<UsageScope, 'from'>,
  event: string,
  measure: 'people' | 'count',
  weeks = 8,
): Promise<number[]> {
  if (scope.projectIds.length === 0) return []
  const from = new Date(scope.to.getTime() - weeks * 7 * 86_400_000)
  const result = await client.query({
    query: `SELECT intDiv(dateDiff('second', timestamp, {to:DateTime64(3, 'UTC')}), 604800) AS k,
        ${measure === 'people' ? `uniqExactIf(${PERSON}, ${PERSON} != '')` : 'count()'} AS n
      FROM events
      WHERE ${IN_SCOPE} AND event = {event:String} AND is_bot = 0
      GROUP BY k`,
    query_params: { ...params({ ...scope, from }), event },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ k: string; n: string }>()
  const out = Array.from({ length: weeks }, () => 0)
  for (const r of rows) {
    const k = Number(r.k)
    if (k >= 0 && k < weeks) out[weeks - 1 - k] = Number(r.n)
  }
  return out
}
