import type { ClickHouseClient } from '@clickhouse/client'
import { type Bucket, bucketSql, ISO_TIMES } from './buckets'
import { toClickHouseTime } from './events'

/**
 * Traffic queries. Each takes the organization and a list of products, or
 * null for all of them, so the same query serves All products, a group and
 * one product. Bots are left out of every number except `bots`.
 */

export interface TrafficScope {
  orgId: string
  /** Null: every product of the organization. An empty list matches nothing. */
  projectIds: string[] | null
  from: Date
  to: Date
  /** IANA zone that day buckets follow ("America/Sao_Paulo"). Default UTC. */
  timeZone?: string
  /** "Source is Google and country is BR": every number of the page follows them. */
  filters?: TrafficFilter[]
  /** The goals a `goal` filter may name, by id. */
  goals?: GoalRule[]
  /**
   * Add the history imported from another tool (`imported_traffic`) to the
   * numbers, by day, where it can count: see `importedCounts`.
   */
  imported?: boolean
}

/** A goal as the queries read it: a page (`*` for any part) or an event of one product. */
export interface GoalRule {
  id: string
  projectId: string
  kind: 'page' | 'event'
  match: string
}

/** A page pattern for LIKE: `*` is any part, the rest is literal. */
export function goalPattern(match: string) {
  return match.replace(/[\\%_]/g, (c) => `\\${c}`).replaceAll('*', '%')
}

/** Events that reach a goal; `n` names its parameters (`<n>p` product, `<n>m` match). */
function goalCondition(goal: GoalRule, n: string) {
  return goal.kind === 'page'
    ? `(project_id = {${n}p:UUID} AND ${PAGEVIEW} AND path LIKE {${n}m:String})`
    : `(project_id = {${n}p:UUID} AND event = {${n}m:String})`
}

function goalParams(goal: GoalRule, n: string) {
  return {
    [`${n}p`]: goal.projectId,
    [`${n}m`]: goal.kind === 'page' ? goalPattern(goal.match) : goal.match,
  }
}

/** One filter of the Traffic page: a row someone clicked. */
export interface TrafficFilter {
  dimension: TrafficFilterDimension
  value: string
}

/** A person: the id the app gave them, else the daily hash. */
const VISITOR = `if(distinct_id != '', distinct_id, visitor_id)`
/** A page of a site or a screen of an app: both are views. */
const PAGEVIEW = `event IN ('$pageview', '$screen')`

/** The product and time part, without filters: what "first page of the day" is read from. */
function base(scope: TrafficScope) {
  return `org_id = {org:UUID}
    ${scope.projectIds ? 'AND project_id IN {projects:Array(UUID)}' : ''}
    AND timestamp >= {from:DateTime64(3, 'UTC')}
    AND timestamp < {to:DateTime64(3, 'UTC')}`
}

/**
 * Dimensions read from the first page view of each visit, so a visit that came
 * from Google stays Google on its next pages (whose referrer is the site
 * itself). The script keeps no session, so a visit is a visitor's day.
 */
const VISIT_DIMENSIONS = new Set<TrafficDimension>([
  'entry',
  'exit',
  'channel',
  'source',
  'campaign',
])

/** Dimensions whose values are pages: listed per product with several products. */
const PAGE_DIMENSIONS = new Set<TrafficDimension>(['page', 'entry', 'exit'])

function columnOf(dimension: TrafficDimension) {
  return dimension === 'entry' || dimension === 'exit' ? 'path' : TRAFFIC_DIMENSIONS[dimension]
}

/**
 * A visit: one visitor, one day, one product, with the value of `dimension` on
 * its first page view (its last for `exit`) and how many page views it had (1:
 * a bounce).
 */
const VISITS = (scope: TrafficScope, dimension: TrafficDimension) => `
  SELECT ${VISITOR} AS v, toDate(timestamp, {tz:String}) AS d, project_id AS p,
    ${dimension === 'exit' ? 'argMax' : 'argMin'}(${columnOf(dimension)}, timestamp) AS origin,
    count() AS views
  FROM events
  WHERE ${base(scope)} AND ${PAGEVIEW} AND is_bot = 0
  GROUP BY v, d, p`

/**
 * How long a page was in view, in milliseconds, from a page leave: the
 * Octadash script's `$duration_ms` (time the tab was visible), else PostHog's
 * `$prev_pageview_duration` (seconds). Capped at 30 minutes, so a tab left
 * open overnight does not count as reading.
 */
const LEAVE_MS = `least(if(JSONHas(properties, '$duration_ms'),
    JSONExtractFloat(properties, '$duration_ms'),
    JSONExtractFloat(properties, '$prev_pageview_duration') * 1000), 1800000)`
/** One page view: the script sends a leave each time the tab hides, with the time so far. */
const VIEW_KEY = `if(JSONExtractString(properties, '$view_id') != '', JSONExtractString(properties, '$view_id'), toString(uuid))`

/**
 * The visits (visitor, day and product) that reached a goal, as a condition on
 * a page view: every page of such a visit passes, the others none.
 */
function goalVisits(scope: TrafficScope, goalId: string, i: number) {
  const goal = scope.goals?.find((g) => g.id === goalId)
  if (!goal) return '0'
  return `(${VISITOR}, toDate(timestamp, {tz:String}), project_id) IN (
            SELECT ${VISITOR}, toDate(timestamp, {tz:String}), project_id FROM events
            WHERE ${base(scope)} AND is_bot = 0 AND ${goalCondition(goal, `f${i}`)})`
}

function filterSql(scope: TrafficScope) {
  return (scope.filters ?? [])
    .map((filter, i) => {
      if (filter.dimension === 'goal') return `AND ${goalVisits(scope, filter.value, i)}`
      return VISIT_DIMENSIONS.has(filter.dimension)
        ? `AND (${VISITOR}, toDate(timestamp, {tz:String}), project_id) IN (
            SELECT v, d, p FROM (${VISITS(scope, filter.dimension)}) WHERE origin = {f${i}:String})`
        : `AND ${columnOf(filter.dimension)} = {f${i}:String}`
    })
    .join('\n    ')
}

function where(scope: TrafficScope) {
  return `${base(scope)}
    ${filterSql(scope)}`
}

function params(scope: TrafficScope) {
  return {
    org: scope.orgId,
    projects: scope.projectIds ?? [],
    from: toClickHouseTime(scope.from),
    to: toClickHouseTime(scope.to),
    tz: scope.timeZone ?? 'UTC',
    ...Object.fromEntries((scope.filters ?? []).map((f, i) => [`f${i}`, f.value])),
    ...Object.assign(
      {},
      ...(scope.filters ?? []).map((f, i) => {
        const goal = f.dimension === 'goal' && scope.goals?.find((g) => g.id === f.value)
        return goal ? goalParams(goal, `f${i}`) : {}
      }),
    ),
  }
}

/**
 * Imported history counts while nothing but products filters the page: the
 * other tool's export has no visits to filter by source, page or goal.
 */
export function importedCounts(scope: TrafficScope) {
  return (
    scope.imported === true &&
    scope.projectIds?.length !== 0 &&
    (scope.filters ?? []).every((f) => f.dimension === 'product')
  )
}

/** Imported rows of one kind whose whole day falls in the scope. */
function importedWhere(scope: TrafficScope, kind: string) {
  return `org_id = {org:UUID}
    ${scope.projectIds ? 'AND project_id IN {projects:Array(UUID)}' : ''}
    AND kind = '${kind}'
    AND toDateTime(day, {tz:String}) >= {from:DateTime64(3, 'UTC')}
    AND toDateTime(day, {tz:String}) < {to:DateTime64(3, 'UTC')}
    ${filterSql(scope)}`
}

export interface ImportedTotals {
  pageviews: number
  /** Each day's visitors added up: the export counts them by day. */
  visitors: number
  visits: number
  bounces: number
}

const NO_IMPORT: ImportedTotals = { pageviews: 0, visitors: 0, visits: 0, bounces: 0 }

/** The imported totals of the scope, per product. */
export async function importedTotals(
  client: ClickHouseClient,
  scope: TrafficScope,
): Promise<Map<string, ImportedTotals>> {
  const totals = new Map<string, ImportedTotals>()
  if (!importedCounts(scope)) return totals
  const result = await client.query({
    query: `
      SELECT toString(project_id) AS product, sum(pageviews) AS pageviews,
        sum(visitors) AS visitors, sum(visits) AS visits, sum(bounces) AS bounces
      FROM imported_traffic
      WHERE ${importedWhere(scope, 'total')}
      GROUP BY product`,
    query_params: params(scope),
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<keyof ImportedTotals | 'product', string>>()
  for (const row of rows) {
    totals.set(row.product, {
      pageviews: Number(row.pageviews),
      visitors: Number(row.visitors),
      visits: Number(row.visits),
      bounces: Number(row.bounces),
    })
  }
  return totals
}

async function importedSum(client: ClickHouseClient, scope: TrafficScope) {
  const sum = { ...NO_IMPORT }
  for (const t of (await importedTotals(client, scope)).values()) {
    sum.pageviews += t.pageviews
    sum.visitors += t.visitors
    sum.visits += t.visits
    sum.bounces += t.bounces
  }
  return sum
}

export interface TrafficSummary {
  pageviews: number
  visitors: number
  /** Visits by bots in the period, kept apart. */
  bots: number
}

export interface TrafficEngagement {
  /** A visit is a visitor's day: the script keeps no session. */
  visits: number
  /** Visits with one page view. */
  bounces: number
  /** Page views whose time in view is known (the page sent a leave). */
  timedViews: number
  /** Their time in view, added up, in milliseconds. */
  viewMs: number
}

/** Page views, per page view the longest leave it sent, for time on page. */
const VIEW_TIMES = (scope: TrafficScope, byPath: boolean) => `
  SELECT project_id, ${byPath ? 'path' : "''"} AS path, ${VIEW_KEY} AS view, max(${LEAVE_MS}) AS ms
  FROM events
  WHERE ${where(scope)} AND event = '$pageleave' AND is_bot = 0
  GROUP BY project_id, path, view
  HAVING ms > 0`

/** Bounce rate and time on page of the scope: visits, one-page visits, timed views. */
export async function trafficEngagement(
  client: ClickHouseClient,
  scope: TrafficScope,
): Promise<TrafficEngagement> {
  const none = { visits: 0, bounces: 0, timedViews: 0, viewMs: 0 }
  if (scope.projectIds?.length === 0) return none
  const result = await client.query({
    query: `
      SELECT v.visits AS visits, v.bounces AS bounces, t.timed AS timed, t.ms AS ms
      FROM (
        SELECT count() AS visits, countIf(views = 1) AS bounces
        FROM (
          SELECT ${VISITOR} AS v, toDate(timestamp, {tz:String}) AS d, count() AS views
          FROM events WHERE ${where(scope)} AND ${PAGEVIEW} AND is_bot = 0
          GROUP BY v, d, project_id)
      ) AS v
      CROSS JOIN (
        SELECT count() AS timed, sum(ms) AS ms FROM (${VIEW_TIMES(scope, false)})
      ) AS t`,
    query_params: params(scope),
    format: 'JSONEachRow',
  })
  const [[row], imported] = await Promise.all([
    result.json<{ visits: string; bounces: string; timed: string; ms: string }>(),
    importedSum(client, scope),
  ])
  if (!row) return none
  return {
    visits: Number(row.visits) + imported.visits,
    bounces: Number(row.bounces) + imported.bounces,
    timedViews: Number(row.timed),
    viewMs: Number(row.ms),
  }
}

export async function trafficSummary(
  client: ClickHouseClient,
  scope: TrafficScope,
): Promise<TrafficSummary> {
  if (scope.projectIds?.length === 0) return { pageviews: 0, visitors: 0, bots: 0 }
  const result = await client.query({
    query: `
      SELECT
        countIf(is_bot = 0) AS pageviews,
        uniqIf(${VISITOR}, is_bot = 0) AS visitors,
        countIf(is_bot = 1) AS bots
      FROM events
      WHERE ${where(scope)} AND ${PAGEVIEW}`,
    query_params: params(scope),
    format: 'JSONEachRow',
  })
  const [[row], imported] = await Promise.all([
    result.json<{ pageviews: string; visitors: string; bots: string }>(),
    importedSum(client, scope),
  ])
  return {
    pageviews: Number(row?.pageviews ?? 0) + imported.pageviews,
    visitors: Number(row?.visitors ?? 0) + imported.visitors,
    bots: Number(row?.bots ?? 0),
  }
}

export interface TrafficPoint {
  /** Start of the bucket. */
  at: Date
  pageviews: number
  visitors: number
}

/**
 * Page views and visitors per hour or per day, with empty buckets filled. Days
 * start at midnight in the scope's time zone.
 */
export async function trafficSeries(
  client: ClickHouseClient,
  scope: TrafficScope,
  bucket: Bucket,
): Promise<TrafficPoint[]> {
  if (scope.projectIds?.length === 0) return []
  const { start, step } = bucketSql(bucket)
  const result = await client.query({
    query: `
      SELECT
        ${start}(timestamp, {tz:String}) AS at,
        count() AS pageviews,
        uniq(${VISITOR}) AS visitors
      FROM events
      WHERE ${where(scope)} AND ${PAGEVIEW} AND is_bot = 0
      GROUP BY at
      ORDER BY at
      WITH FILL
        FROM ${start}(toDateTime({from:DateTime64(3, 'UTC')}, 'UTC'), {tz:String})
        TO toDateTime({to:DateTime64(3, 'UTC')}, 'UTC')
        STEP ${step}`,
    query_params: params(scope),
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ at: string; pageviews: string; visitors: string }>()
  const points = rows.map((row) => ({
    at: new Date(row.at),
    pageviews: Number(row.pageviews),
    visitors: Number(row.visitors),
  }))
  if (bucket === 'day') {
    const byTime = new Map(points.map((p) => [p.at.getTime(), p]))
    for (const day of await importedDays(client, scope)) {
      const point = byTime.get(day.at.getTime())
      if (!point) continue
      point.pageviews += day.pageviews
      point.visitors += day.visitors
    }
  }
  return points
}

/** Imported page views and visitors per day and product (days start in the scope's zone). */
async function importedDays(
  client: ClickHouseClient,
  scope: TrafficScope,
): Promise<(TrafficPoint & { product: string })[]> {
  if (!importedCounts(scope)) return []
  const result = await client.query({
    query: `
      SELECT toString(project_id) AS product, toDateTime(day, {tz:String}) AS at,
        sum(pageviews) AS pageviews, sum(visitors) AS visitors
      FROM imported_traffic
      WHERE ${importedWhere(scope, 'total')}
      GROUP BY product, at
      ORDER BY product, at`,
    query_params: params(scope),
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    product: string
    at: string
    pageviews: string
    visitors: string
  }>()
  return rows.map((row) => ({
    product: row.product,
    at: new Date(row.at),
    pageviews: Number(row.pageviews),
    visitors: Number(row.visitors),
  }))
}

/**
 * The totals and the series of one scope in a single pass: the Traffic page
 * shows both, and two queries read every page view of the period twice. The
 * totals merge the buckets' visitor states, so they count each visitor once
 * over the period, as `trafficSummary` does.
 */
export async function trafficTotalsAndSeries(
  client: ClickHouseClient,
  scope: TrafficScope,
  bucket: Bucket,
): Promise<{ summary: TrafficSummary; series: TrafficPoint[] }> {
  if (scope.projectIds?.length === 0) {
    return { summary: { pageviews: 0, visitors: 0, bots: 0 }, series: [] }
  }
  const { start, step } = bucketSql(bucket)
  const result = await client.query({
    query: `
      SELECT at, pageviews, finalizeAggregation(seen) AS visitors,
        sum(pageviews) OVER () AS all_pageviews,
        uniqMerge(seen) OVER () AS all_visitors,
        sum(bots) OVER () AS all_bots
      FROM (
        SELECT
          ${start}(timestamp, {tz:String}) AS at,
          countIf(is_bot = 0) AS pageviews,
          uniqStateIf(${VISITOR}, is_bot = 0) AS seen,
          countIf(is_bot = 1) AS bots
        FROM events
        WHERE ${where(scope)} AND ${PAGEVIEW}
        GROUP BY at
      )
      ORDER BY at
      WITH FILL
        FROM ${start}(toDateTime({from:DateTime64(3, 'UTC')}, 'UTC'), {tz:String})
        TO toDateTime({to:DateTime64(3, 'UTC')}, 'UTC')
        STEP ${step}`,
    query_params: params(scope),
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    at: string
    pageviews: string
    visitors: string
    all_pageviews: string
    all_visitors: string
    all_bots: string
  }>()
  // Rows WITH FILL added carry zeros, also in the window columns.
  const most = (pick: (row: (typeof rows)[number]) => string) =>
    rows.reduce((max, row) => Math.max(max, Number(pick(row))), 0)
  const series = rows.map((row) => ({
    at: new Date(row.at),
    pageviews: Number(row.pageviews),
    visitors: Number(row.visitors),
  }))
  const [imported, days] = await Promise.all([
    importedSum(client, scope),
    bucket === 'day' ? importedDays(client, scope) : Promise.resolve([]),
  ])
  const byTime = new Map(series.map((p) => [p.at.getTime(), p]))
  for (const day of days) {
    const point = byTime.get(day.at.getTime())
    if (!point) continue
    point.pageviews += day.pageviews
    point.visitors += day.visitors
  }
  return {
    summary: {
      pageviews: most((r) => r.all_pageviews) + imported.pageviews,
      visitors: most((r) => r.all_visitors) + imported.visitors,
      bots: most((r) => r.all_bots),
    },
    series,
  }
}

/**
 * The same series split by product, for a sparkline per row. Buckets without
 * visits are left out; `fillSeries` puts them back from the scope's series.
 */
export async function trafficSeriesByProduct(
  client: ClickHouseClient,
  scope: TrafficScope,
  bucket: Bucket,
): Promise<Map<string, TrafficPoint[]>> {
  const series = new Map<string, TrafficPoint[]>()
  if (scope.projectIds?.length === 0) return series
  const { start } = bucketSql(bucket)
  const result = await client.query({
    query: `
      SELECT
        toString(project_id) AS product,
        ${start}(timestamp, {tz:String}) AS at,
        count() AS pageviews,
        uniq(${VISITOR}) AS visitors
      FROM events
      WHERE ${where(scope)} AND ${PAGEVIEW} AND is_bot = 0
      GROUP BY product, at
      ORDER BY product, at`,
    query_params: params(scope),
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    product: string
    at: string
    pageviews: string
    visitors: string
  }>()
  for (const row of rows) {
    const points = series.get(row.product) ?? []
    points.push({
      at: new Date(row.at),
      pageviews: Number(row.pageviews),
      visitors: Number(row.visitors),
    })
    series.set(row.product, points)
  }
  if (bucket === 'day') {
    for (const day of await importedDays(client, scope)) {
      const points = series.get(day.product) ?? []
      const point = points.find((p) => p.at.getTime() === day.at.getTime())
      if (point) {
        point.pageviews += day.pageviews
        point.visitors += day.visitors
      } else points.push({ at: day.at, pageviews: day.pageviews, visitors: day.visitors })
      series.set(day.product, points)
    }
    for (const points of series.values()) points.sort((a, b) => a.at.getTime() - b.at.getTime())
  }
  return series
}

/** Puts back the empty buckets of a sparse series, taking the buckets from a full one. */
export function fillSeries(sparse: TrafficPoint[], buckets: Date[]): TrafficPoint[] {
  const byTime = new Map(sparse.map((point) => [point.at.getTime(), point]))
  return buckets.map((at) => byTime.get(at.getTime()) ?? { at, pageviews: 0, visitors: 0 })
}

/** People with a page view in the last few minutes: "N online now". */
export async function onlineNow(
  client: ClickHouseClient,
  scope: Pick<TrafficScope, 'orgId' | 'projectIds'>,
  at: Date,
  minutes = 5,
): Promise<number> {
  const from = new Date(at.getTime() - minutes * 60_000)
  return (await trafficSummary(client, { ...scope, from, to: at })).visitors
}

const SITE = (hosts: string) => `match(referrer_host, '(^|[.])(${hosts})$')`

/**
 * Where a visit came from, in the groups people think in. Order matters: a
 * paid campaign from Google is Paid, Gemini is AI before google.* is Search.
 */
export const CHANNEL_SQL = `multiIf(
  match(lower(utm_medium), '^(cpc|ppc|paid|paidsearch|paid_search|paid-search|paidsocial|paid_social|paid-social|display|ads?)$'), 'paid',
  match(lower(utm_medium), 'e-?mail|newsletter') OR match(lower(utm_source), 'newsletter|e-?mail'), 'email',
  ${SITE('chatgpt[.]com|openai[.]com|perplexity[.]ai|claude[.]ai|gemini[.]google[.]com|copilot[.]microsoft[.]com|you[.]com|phind[.]com')}
    OR match(lower(utm_source), '^(chatgpt([.]com)?|openai|perplexity|claude|gemini|copilot)$'), 'ai',
  ${SITE('google[.][a-z.]+|bing[.]com|duckduckgo[.]com|search[.]yahoo[.]com|yandex[.][a-z.]+|ecosia[.]org|baidu[.]com|search[.]brave[.]com')}, 'search',
  ${SITE('facebook[.]com|fb[.]com|instagram[.]com|t[.]co|twitter[.]com|x[.]com|linkedin[.]com|lnkd[.]in|youtube[.]com|youtu[.]be|reddit[.]com|tiktok[.]com|pinterest[.][a-z.]+|threads[.]net|whatsapp[.]com|wa[.]me|bsky[.]app|news[.]ycombinator[.]com')}
    OR match(lower(utm_source), '^(facebook|fb|instagram|ig|twitter|x|linkedin|youtube|reddit|tiktok|pinterest|threads|whatsapp|bluesky)$'), 'social',
  referrer_host = '' AND utm_source = '', 'direct',
  'referral')`

const SCREEN_WIDTH = `JSONExtractUInt(properties, '$screen_width')`

/** What a breakdown can group by. `source` is the UTM source, else the referring site. */
export const TRAFFIC_DIMENSIONS = {
  page: 'path',
  channel: CHANNEL_SQL,
  source: `if(utm_source != '', utm_source, referrer_host)`,
  campaign: 'utm_campaign',
  browser: 'browser',
  os: 'os',
  device: 'device',
  /** Width of the screen in groups: phone, tablet, laptop, desktop. Empty: not sent. */
  screen: `multiIf(${SCREEN_WIDTH} = 0, '', ${SCREEN_WIDTH} < 576, 'phone', ${SCREEN_WIDTH} < 992, 'tablet', ${SCREEN_WIDTH} < 1440, 'laptop', 'desktop')`,
  country: 'country',
  product: 'toString(project_id)',
  /** The source (site, docs, app) that sent the page view: one product, several sites. */
  origin: 'toString(source_id)',
} as const

export type TrafficDimension = keyof typeof TRAFFIC_DIMENSIONS | 'entry' | 'exit'

/**
 * Where imported history keeps each dimension: the kind of its rows and the
 * value read from them. The export has no screen widths and no sources of
 * Octadash, so those lists stay Octadash's own.
 */
const IMPORTED: Partial<Record<TrafficDimension, { kind: string; value: string }>> = {
  page: { kind: 'page', value: 'value' },
  entry: { kind: 'entry', value: 'value' },
  exit: { kind: 'exit', value: 'value' },
  channel: { kind: 'source', value: CHANNEL_SQL },
  source: { kind: 'source', value: TRAFFIC_DIMENSIONS.source },
  campaign: { kind: 'source', value: 'utm_campaign' },
  country: { kind: 'country', value: 'value' },
  device: { kind: 'device', value: 'value' },
  browser: { kind: 'browser', value: 'value' },
  os: { kind: 'os', value: 'value' },
  product: { kind: 'total', value: 'toString(project_id)' },
}
/** A filter can also keep the visits that reached a goal (its id as the value). */
export type TrafficFilterDimension = TrafficDimension | 'goal'

export interface TrafficRow {
  /** Empty means unknown: direct visits for `source`, no proxy header for `country`. */
  value: string
  /** For pages, with every product in scope: whose page it is. */
  product?: string
  pageviews: number
  visitors: number
  /** Share of this row's visits that saw one page (entry, exit, channel, source, campaign). */
  bounce?: number
  /** Average seconds a page of this row was in view, when its views sent a leave (pages). */
  seconds?: number
}

export interface BreakdownOptions {
  limit?: number
  offset?: number
  /** Only values that contain this, any case. */
  search?: string
  /** Pages grouped per product, for All products and groups. */
  byProduct?: boolean
}

/** A visit dimension's value in the rows of `visitRows`: the exit page has its own column. */
function visitColumnOf(dimension: TrafficDimension) {
  return dimension === 'exit' ? 'exit_path' : columnOf(dimension)
}

function valueExpression(dimension: TrafficDimension) {
  return VISIT_DIMENSIONS.has(dimension)
    ? visitColumnOf(dimension)
    : TRAFFIC_DIMENSIONS[dimension as keyof typeof TRAFFIC_DIMENSIONS]
}

/**
 * The page views a breakdown reads, for a dimension of the page view itself
 * (page, country, device): one row per page view, `pv` 1.
 */
function pageviewRows(scope: TrafficScope) {
  return `(
      SELECT *, cityHash64(${VISITOR}) AS v, 1 AS pv FROM events
      WHERE ${where(scope)} AND ${PAGEVIEW} AND is_bot = 0
    )`
}

/** The columns the visit dimensions read, from the visit's first page view. */
const VISIT_COLUMNS = ['path', 'utm_source', 'utm_medium', 'utm_campaign', 'referrer_host']

/**
 * For a dimension of the visit (entry and exit page, channel, source,
 * campaign): one row per visit (visitor, day and product) carrying the columns
 * of its first page view under their own names, so the dimension's expression
 * reads them as it reads a page view, the path of its last as `exit_path`, how
 * many of its page views pass the filters as `pv` and how many it had in all as
 * `views` (1: a bounce).
 * One pass over the page views, no join back to them, and the expressions
 * (the channel's patterns) run once per visit instead of once per page view.
 */
function visitRows(scope: TrafficScope) {
  const filters = scope.filters ?? []
  const pageFilters = filters.flatMap((filter, i) =>
    filter.dimension === 'goal'
      ? [goalVisits(scope, filter.value, i)]
      : VISIT_DIMENSIONS.has(filter.dimension)
        ? []
        : [`${columnOf(filter.dimension)} = {f${i}:String}`],
  )
  const visitFilters = filters.flatMap((filter, i) =>
    filter.dimension !== 'goal' && VISIT_DIMENSIONS.has(filter.dimension)
      ? [`${visitColumnOf(filter.dimension)} = {f${i}:String}`]
      : [],
  )
  return `(
      SELECT v, d, project_id, pv, views, exit_path,
        ${VISIT_COLUMNS.map((column, i) => `first.${i + 1} AS ${column}`).join(', ')}
      FROM (
        SELECT
          cityHash64(${VISITOR}) AS v,
          toDate(timestamp, {tz:String}) AS d,
          project_id,
          argMin(tuple(${VISIT_COLUMNS.map((column) => `toString(${column})`).join(', ')}), timestamp) AS first,
          argMax(path, timestamp) AS exit_path,
          countIf(${pageFilters.join(' AND ') || '1'}) AS pv,
          count() AS views
        FROM events
        WHERE ${base(scope)} AND ${PAGEVIEW} AND is_bot = 0
        GROUP BY v, d, project_id
        HAVING pv > 0
      )
      ${visitFilters.length > 0 ? `WHERE ${visitFilters.join(' AND ')}` : ''}
    )`
}

function rowsFor(scope: TrafficScope, dimension: TrafficDimension) {
  return VISIT_DIMENSIONS.has(dimension) ? visitRows(scope) : pageviewRows(scope)
}

export interface TrafficList {
  /** The top values, as `trafficBreakdown` returns them. */
  rows: TrafficRow[]
  /** How many different values there are, as `trafficDistinct` counts them. */
  total: number
}

/**
 * Several breakdowns at once, for the Traffic page: one pass over the page
 * views for the dimensions of the page view and one for those of the visit,
 * instead of two queries per dimension. `limits` says how many rows each
 * dimension keeps.
 */
export async function trafficLists(
  client: ClickHouseClient,
  scope: TrafficScope,
  limits: Partial<Record<TrafficDimension, number>>,
  byProduct = false,
): Promise<Partial<Record<TrafficDimension, TrafficList>>> {
  const dimensions = Object.keys(limits) as TrafficDimension[]
  const lists: Partial<Record<TrafficDimension, TrafficList>> = Object.fromEntries(
    dimensions.map((d) => [d, { rows: [], total: 0 }]),
  )
  if (scope.projectIds?.length === 0 || dimensions.length === 0) return lists
  if (importedCounts(scope)) {
    // Imported history adds rows of its own to each list: one breakdown per
    // dimension, as the lists were read before they shared a pass.
    await Promise.all(
      dimensions.map(async (d) => {
        const [rows, total] = await Promise.all([
          trafficBreakdown(client, scope, d, { limit: limits[d] ?? 10, byProduct }),
          trafficDistinct(client, scope, d, byProduct),
        ])
        lists[d] = { rows, total }
      }),
    )
    return lists
  }
  const ofPage = dimensions.filter((d) => !VISIT_DIMENSIONS.has(d))
  const ofVisit = dimensions.filter((d) => VISIT_DIMENSIONS.has(d))
  const perProduct = (d: TrafficDimension) => byProduct && PAGE_DIMENSIONS.has(d)
  // One GROUPING SETS query per kind of dimension: a single pass that groups
  // the same rows several ways. grouping(x) = 0 marks the set a row came from.
  const grouped = (list: TrafficDimension[], rows: string, visit: boolean) => {
    const column = (i: number) => `c${i}`
    const which = (pick: (d: TrafficDimension, i: number) => string, otherwise: string) =>
      `multiIf(${list.map((d, i) => `grouping(${column(i)}) = 0, ${pick(d, i)}`).join(', ')}, ${otherwise})`
    return `
    SELECT dim, value, product, pageviews, visitors, visits, bounces, total FROM (
      SELECT dim, value, product, pageviews, visitors, visits, bounces,
        count() OVER (PARTITION BY dim) AS total,
        row_number() OVER (PARTITION BY dim ORDER BY visitors DESC, pageviews DESC, value) AS rank
      FROM (
        SELECT
          ${which((d) => `'${d}'`, "''")} AS dim,
          ${which((_, i) => column(i), "''")} AS value,
          ${which((d) => (perProduct(d) ? 'toString(project_id)' : "''"), "''")} AS product,
          sum(pv) AS pageviews,
          uniq(v) AS visitors,
          ${visit ? 'count()' : '0'} AS visits,
          ${visit ? 'countIf(views = 1)' : '0'} AS bounces
        FROM (
          SELECT v, pv, project_id, ${visit ? 'views' : '0 AS views'},
            ${list.map((d, i) => `toString(${valueExpression(d)}) AS ${column(i)}`).join(',\n            ')}
          FROM ${rows}
        )
        GROUP BY GROUPING SETS (${list
          .map((d, i) => `(${column(i)}${perProduct(d) ? ', project_id' : ''})`)
          .join(', ')})
      )
    )
    WHERE rank <= {limits:Map(String, UInt32)}[dim]
    ORDER BY dim, rank`
  }
  const parts: [TrafficDimension[], string, boolean][] = [
    [ofPage, pageviewRows(scope), false],
    [ofVisit, visitRows(scope), true],
  ]
  const queries = parts.flatMap(([list, rows, visit]) =>
    list.length > 0 ? [grouped(list, rows, visit)] : [],
  )
  const results = await Promise.all(
    queries.map(async (query) => {
      const result = await client.query({
        query,
        query_params: { ...params(scope), limits },
        format: 'JSONEachRow',
      })
      return result.json<{
        dim: TrafficDimension
        value: string
        product: string
        pageviews: string
        visitors: string
        visits: string
        bounces: string
        total: string
      }>()
    }),
  )
  for (const row of results.flat()) {
    const list = lists[row.dim]
    if (!list) continue
    list.total = Number(row.total)
    list.rows.push({
      value: row.value,
      ...(row.product ? { product: row.product } : {}),
      pageviews: Number(row.pageviews),
      visitors: Number(row.visitors),
      ...(VISIT_DIMENSIONS.has(row.dim) && Number(row.visits) > 0
        ? { bounce: Number(row.bounces) / Number(row.visits) }
        : {}),
    })
  }
  const pages = lists.page?.rows ?? []
  if (pages.length > 0) {
    const times = await pageTimes(
      client,
      scope,
      pages.map((r) => r.value),
    )
    for (const row of pages) {
      const ms = times.get(`${perProduct('page') ? (row.product ?? '') : ''}:${row.value}`)
      if (ms !== undefined) row.seconds = ms / 1000
    }
  }
  return lists
}

/** Top values of one dimension, by visitors. */
export async function trafficBreakdown(
  client: ClickHouseClient,
  scope: TrafficScope,
  dimension: TrafficDimension,
  options: number | BreakdownOptions = 10,
): Promise<TrafficRow[]> {
  if (scope.projectIds?.length === 0) return []
  const {
    limit = 10,
    offset = 0,
    search = '',
    byProduct = false,
  } = typeof options === 'number' ? { limit: options } : options
  const expression = valueExpression(dimension)
  const perProduct = byProduct && PAGE_DIMENSIONS.has(dimension)
  const visit = VISIT_DIMENSIONS.has(dimension)
  const imported = importedCounts(scope) ? IMPORTED[dimension] : undefined
  const result = await client.query({
    query: `
      SELECT value, product, sum(pageviews) AS pageviews, sum(visitors) AS visitors,
        sum(visits) AS visits, sum(bounces) AS bounces
      FROM (
        SELECT
          ${expression} AS value,
          ${perProduct ? 'toString(project_id)' : "''"} AS product,
          sum(pv) AS pageviews,
          uniq(v) AS visitors,
          ${visit ? 'count()' : 'toUInt64(0)'} AS visits,
          ${visit ? 'countIf(views = 1)' : 'toUInt64(0)'} AS bounces
        FROM ${rowsFor(scope, dimension)}
        GROUP BY value, product
        ${
          imported
            ? `UNION ALL
        SELECT
          ${imported.value} AS value,
          ${perProduct ? 'toString(project_id)' : "''"} AS product,
          sum(pageviews) AS pageviews,
          sum(visitors) AS visitors,
          ${visit ? 'sum(visits)' : 'toUInt64(0)'} AS visits,
          ${visit ? 'sum(bounces)' : 'toUInt64(0)'} AS bounces
        FROM imported_traffic
        WHERE ${importedWhere(scope, imported.kind)}
        GROUP BY value, product`
            : ''
        }
      )
      ${search ? 'WHERE positionCaseInsensitiveUTF8(value, {search:String}) > 0' : ''}
      GROUP BY value, product
      ORDER BY visitors DESC, pageviews DESC, value
      LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
    query_params: { ...params(scope), limit, offset, search },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    value: string
    product: string
    pageviews: string
    visitors: string
    visits: string
    bounces: string
  }>()
  const list: TrafficRow[] = rows.map((row) => ({
    value: row.value,
    ...(row.product ? { product: row.product } : {}),
    pageviews: Number(row.pageviews),
    visitors: Number(row.visitors),
    ...(visit && Number(row.visits) > 0
      ? { bounce: Number(row.bounces) / Number(row.visits) }
      : {}),
  }))
  if (dimension === 'page' && list.length > 0) {
    const times = await pageTimes(
      client,
      scope,
      list.map((r) => r.value),
    )
    for (const row of list) {
      const ms = times.get(`${perProduct ? (row.product ?? '') : ''}:${row.value}`)
      if (ms !== undefined) row.seconds = ms / 1000
    }
  }
  return list
}

/** Average time in view per page (and per product), for the pages given. */
async function pageTimes(
  client: ClickHouseClient,
  scope: TrafficScope,
  paths: string[],
): Promise<Map<string, number>> {
  const result = await client.query({
    query: `
      SELECT toString(project_id) AS product, path, sum(ms) AS ms, count() AS n
      FROM (${VIEW_TIMES(scope, true)})
      WHERE path IN {paths:Array(String)}
      GROUP BY product, path`,
    query_params: { ...params(scope), paths },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ product: string; path: string; ms: number; n: string }>()
  // Per product, and per path alone for a list that does not split products.
  const times = new Map<string, number>()
  const all = new Map<string, { ms: number; n: number }>()
  for (const row of rows) {
    const ms = Number(row.ms)
    const n = Number(row.n)
    times.set(`${row.product}:${row.path}`, ms / n)
    const sum = all.get(row.path) ?? { ms: 0, n: 0 }
    all.set(row.path, { ms: sum.ms + ms, n: sum.n + n })
  }
  for (const [path, sum] of all) times.set(`:${path}`, sum.ms / sum.n)
  return times
}

/** How many different values a dimension has: "184 sources". Pages per product with `byProduct`. */
export async function trafficDistinct(
  client: ClickHouseClient,
  scope: TrafficScope,
  dimension: TrafficDimension,
  byProduct = false,
): Promise<number> {
  if (scope.projectIds?.length === 0) return 0
  const value = valueExpression(dimension)
  const perProduct = byProduct && PAGE_DIMENSIONS.has(dimension)
  const product = perProduct ? 'toString(project_id)' : "''"
  const imported = importedCounts(scope) ? IMPORTED[dimension] : undefined
  const result = await client.query({
    query: `
      SELECT uniq(product, value) AS n FROM (
        SELECT DISTINCT ${product} AS product, ${value} AS value FROM ${rowsFor(scope, dimension)}
        ${
          imported
            ? `UNION ALL
        SELECT DISTINCT ${product} AS product, ${imported.value} AS value FROM imported_traffic
        WHERE ${importedWhere(scope, imported.kind)}`
            : ''
        }
      )`,
    query_params: params(scope),
    format: 'JSONEachRow',
  })
  const [row] = await result.json<{ n: string }>()
  return Number(row?.n ?? 0)
}

/** How far back a visitor counts as returning. */
const RETURNING_LOOKBACK_DAYS = 90

/**
 * Visitors who had come on an earlier day, among those of sources that count
 * returning visitors (`sourceIds`: the others change their id every day, so
 * nobody would ever return). Null when no source in scope counts them.
 */
export async function trafficReturning(
  client: ClickHouseClient,
  scope: TrafficScope,
  sourceIds: string[],
): Promise<{ visitors: number; returning: number } | null> {
  if (sourceIds.length === 0 || scope.projectIds?.length === 0) return null
  const wide = {
    ...scope,
    from: new Date(scope.from.getTime() - RETURNING_LOOKBACK_DAYS * 86_400_000),
  }
  const result = await client.query({
    query: `
      SELECT count() AS visitors, countIf(earlier) AS returning
      FROM (
        SELECT
          ${VISITOR} AS v,
          toDate(min(timestamp), {tz:String}) < toDate(minIf(timestamp, timestamp >= {start:DateTime64(3, 'UTC')}), {tz:String}) AS earlier
        FROM events
        WHERE ${where(wide)} AND ${PAGEVIEW} AND is_bot = 0
          AND source_id IN {sources:Array(UUID)}
        GROUP BY v
        HAVING countIf(timestamp >= {start:DateTime64(3, 'UTC')}) > 0
      )`,
    query_params: { ...params(wide), start: toClickHouseTime(scope.from), sources: sourceIds },
    format: 'JSONEachRow',
  })
  const [row] = await result.json<{ visitors: string; returning: string }>()
  return { visitors: Number(row?.visitors ?? 0), returning: Number(row?.returning ?? 0) }
}

/** The newest page view of one source in the last day: "it works" on Set up Traffic. */
export async function lastPageview(
  client: ClickHouseClient,
  orgId: string,
  sourceId: string,
  now = new Date(),
): Promise<{ at: Date; path: string } | null> {
  const result = await client.query({
    query: `
      SELECT max(timestamp) AS at, argMax(path, timestamp) AS path, count() AS n
      FROM events
      WHERE org_id = {org:UUID} AND source_id = {source:UUID} AND ${PAGEVIEW}
        AND timestamp >= {from:DateTime64(3, 'UTC')}`,
    query_params: {
      org: orgId,
      source: sourceId,
      from: toClickHouseTime(new Date(now.getTime() - 86_400_000)),
    },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const [row] = await result.json<{ at: string; path: string; n: string }>()
  if (!row || Number(row.n) === 0) return null
  return { at: new Date(row.at), path: row.path }
}

/** Counts of one product over the last 24 hours and the 7 days before them. */
export interface WindowCounts {
  last24h: number
  lastWeek: number
}

/** Page views of a product against what its server saw, for "Page views dropped". */
export interface PageviewNormal {
  orgId: string
  projectId: string
  pageviews: WindowCounts
  /** The first page view in the 8 days looked at. */
  oldest: Date
  /** Server spans (requests the server answered), when the product sends traces. */
  spans: WindowCounts | null
  /** Log lines, when the product sends logs. */
  logs: WindowCounts | null
}

/**
 * Each product's page views, server spans and log lines in the last 24 hours
 * and the 7 days before, from three cheap counts over the sorting key.
 * Products without page views are left out.
 */
export async function pageviewNormals(
  client: ClickHouseClient,
  at: Date,
): Promise<PageviewNormal[]> {
  const day = 86_400_000
  const params = {
    at: toClickHouseTime(at),
    d1: toClickHouseTime(new Date(at.getTime() - day)),
    d8: toClickHouseTime(new Date(at.getTime() - 8 * day)),
  }
  const windows = `countIf(timestamp >= {d1:DateTime64(3, 'UTC')}) AS last24h,
        countIf(timestamp < {d1:DateTime64(3, 'UTC')}) AS lastWeek`
  const range = `timestamp >= {d8:DateTime64(3, 'UTC')} AND timestamp <= {at:DateTime64(3, 'UTC')}`
  type Row = { org: string; project: string; last24h: string; lastWeek: string; oldest?: string }
  const run = async (query: string) =>
    (
      await client.query({
        query,
        query_params: params,
        clickhouse_settings: ISO_TIMES,
        format: 'JSONEachRow',
      })
    ).json<Row>()
  const [views, spans, logs] = await Promise.all([
    run(`SELECT toString(org_id) AS org, toString(project_id) AS project, ${windows},
        min(timestamp) AS oldest
      FROM events WHERE ${PAGEVIEW} AND is_bot = 0 AND ${range}
      GROUP BY org_id, project_id`),
    run(`SELECT toString(org_id) AS org, toString(project_id) AS project, ${windows}
      FROM spans WHERE kind = 'server' AND ${range}
      GROUP BY org_id, project_id`),
    run(`SELECT toString(org_id) AS org, toString(project_id) AS project, ${windows}
      FROM logs WHERE ${range}
      GROUP BY org_id, project_id`),
  ])
  const counts = (row: Row | undefined): WindowCounts | null =>
    row ? { last24h: Number(row.last24h), lastWeek: Number(row.lastWeek) } : null
  const byProject = (rows: Row[]) => new Map(rows.map((row) => [row.project, row]))
  const spansBy = byProject(spans)
  const logsBy = byProject(logs)
  return views.map((row) => ({
    orgId: row.org,
    projectId: row.project,
    pageviews: counts(row) as WindowCounts,
    oldest: row.oldest ? new Date(row.oldest) : at,
    spans: counts(spansBy.get(row.project)),
    logs: counts(logsBy.get(row.project)),
  }))
}

export interface GoalCount {
  /** Visitors who reached it in the period. */
  visitors: number
  /** Times it was reached: page views of the page, or events. */
  completions: number
}

/**
 * Visitors who reached each goal and how many times, with the page's
 * filters. Bots are left out.
 */
export async function goalConversions(
  client: ClickHouseClient,
  scope: TrafficScope,
  goals: GoalRule[],
): Promise<Map<string, GoalCount>> {
  const counts = new Map<string, GoalCount>()
  if (goals.length === 0 || scope.projectIds?.length === 0) return counts
  const parts = goals.map((goal, i) => goalCondition(goal, `g${i}`))
  const result = await client.query({
    query: `
      SELECT
        ${parts.map((c, i) => `uniqIf(${VISITOR}, ${c}) AS v${i}, countIf(${c}) AS n${i}`).join(',\n        ')}
      FROM events
      WHERE ${where(scope)} AND is_bot = 0 AND (${parts.join(' OR ')})`,
    query_params: {
      ...params(scope),
      ...Object.assign({}, ...goals.map((goal, i) => goalParams(goal, `g${i}`))),
    },
    format: 'JSONEachRow',
  })
  const [row] = await result.json<Record<string, string>>()
  goals.forEach((goal, i) => {
    counts.set(goal.id, {
      visitors: Number(row?.[`v${i}`] ?? 0),
      completions: Number(row?.[`n${i}`] ?? 0),
    })
  })
  return counts
}

/**
 * Core Web Vitals, from `$web_vitals` events: the Octadash script's (one per
 * page view, sent again when a value changed) and PostHog's, with the same
 * property names (`$web_vitals_LCP_value` and so on).
 */
export const WEB_VITALS = ['LCP', 'INP', 'CLS', 'FCP', 'TTFB'] as const
export type WebVital = (typeof WEB_VITALS)[number]

/** Google's limits: good up to the first value, poor above the second. Milliseconds, CLS has no unit. */
export const WEB_VITAL_LIMITS: Record<WebVital, readonly [number, number]> = {
  LCP: [2500, 4000],
  INP: [200, 500],
  CLS: [0.1, 0.25],
  FCP: [1800, 3000],
  TTFB: [800, 1800],
}

export type WebVitalRating = 'good' | 'improve' | 'poor'

/** Good, needs improvement or poor, by Google's limits. */
export function rateWebVital(vital: WebVital, value: number): WebVitalRating {
  const [good, poor] = WEB_VITAL_LIMITS[vital]
  return value <= good ? 'good' : value > poor ? 'poor' : 'improve'
}

export interface WebVitalSummary {
  /** The 75th percentile of page views, as Google judges a page; null without samples. */
  p75: number | null
  /** Page views that measured it. */
  samples: number
  good: number
  improve: number
  poor: number
}

export interface WebVitalsPage {
  path: string
  product: string
  /** Page views that sent vitals. */
  views: number
  p75: Record<WebVital, number | null>
}

export interface WebVitals {
  /** Page views that sent vitals. */
  views: number
  vitals: Record<WebVital, WebVitalSummary>
  /** The pages with the most measured views, most first. */
  pages: WebVitalsPage[]
}

const vitalValue = (vital: WebVital) =>
  `if(JSONHas(properties, '$web_vitals_${vital}_value'), JSONExtractFloat(properties, '$web_vitals_${vital}_value'), NULL)`

/**
 * The vitals of the scope (with its filters, like every number of the page)
 * and of its busiest pages. A page view counts once: the largest value it
 * sent of each vital (INP and CLS only grow while the page is open).
 */
export async function webVitals(
  client: ClickHouseClient,
  scope: TrafficScope,
  pages = 10,
): Promise<WebVitals> {
  const empty = (): WebVitalSummary => ({ p75: null, samples: 0, good: 0, improve: 0, poor: 0 })
  const none: WebVitals = {
    views: 0,
    vitals: Object.fromEntries(WEB_VITALS.map((v) => [v, empty()])) as Record<
      WebVital,
      WebVitalSummary
    >,
    pages: [],
  }
  if (scope.projectIds?.length === 0) return none
  const result = await client.query({
    query: `
      WITH views AS (
        SELECT project_id, path, ${VIEW_KEY} AS view,
          ${WEB_VITALS.map((v) => `max(${vitalValue(v)}) AS ${v}`).join(',\n          ')}
        FROM events
        WHERE ${where(scope)} AND event = '$web_vitals' AND is_bot = 0
        GROUP BY project_id, path, view
      )
      SELECT * FROM (
        SELECT grouping(project_id, path) != 0 AS whole,
          if(whole, '', path) AS page,
          if(whole, '', toString(project_id)) AS product,
          count() AS views,
          ${WEB_VITALS.map((v) => {
            const [good, poor] = WEB_VITAL_LIMITS[v]
            return `quantile(0.75)(${v}) AS ${v}_p75, count(${v}) AS ${v}_n,
          countIf(${v} <= ${good}) AS ${v}_good, countIf(${v} > ${poor}) AS ${v}_poor`
          }).join(',\n          ')}
        FROM views
        GROUP BY GROUPING SETS ((), (project_id, path))
      )
      ORDER BY whole DESC, views DESC, page
      LIMIT {limit:UInt32}`,
    query_params: { ...params(scope), limit: pages + 1 },
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string | number | null>>()
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))
  const out: WebVitals = { ...none, pages: [] }
  for (const row of rows) {
    const views = Number(row.views)
    if (views === 0) continue
    const p75 = Object.fromEntries(WEB_VITALS.map((v) => [v, num(row[`${v}_p75`])])) as Record<
      WebVital,
      number | null
    >
    if (Number(row.whole)) {
      out.views = views
      out.vitals = Object.fromEntries(
        WEB_VITALS.map((v) => {
          const samples = Number(row[`${v}_n`])
          const good = Number(row[`${v}_good`])
          const poor = Number(row[`${v}_poor`])
          return [
            v,
            {
              p75: samples > 0 ? p75[v] : null,
              samples,
              good,
              poor,
              improve: samples - good - poor,
            },
          ]
        }),
      ) as Record<WebVital, WebVitalSummary>
    } else {
      out.pages.push({ path: String(row.page), product: String(row.product), views, p75 })
    }
  }
  return out
}
