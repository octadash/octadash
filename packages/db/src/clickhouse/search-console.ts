import type { ClickHouseClient } from './client'
import { LATEST_STORE_ROWS } from './stores'

/**
 * Google Search Console numbers of a product's sites, from store_rows: each
 * day's totals (search_days) and the top queries and pages of each day.
 * Position is averaged by impressions, as Search Console does across days;
 * CTR is clicks over impressions of the whole period, never an average.
 */

export interface SearchTotals {
  clicks: number
  impressions: number
  /** 0 to 1; null without impressions. */
  ctr: number | null
  /** Average position, 1 is the top; null without impressions. */
  position: number | null
}

export interface SearchTopRow extends SearchTotals {
  /** The query, or the page address. */
  key: string
}

export interface SearchSummary {
  /** The last day Google has final numbers for; null when nothing came yet. */
  through: string | null
  /** First and last day of the period, both included. */
  from: string | null
  days: number
  period: SearchTotals
  /** The same number of days just before. */
  before: SearchTotals
  /** Clicks and impressions per day of the period, oldest first. */
  daily: { day: string; clicks: number; impressions: number }[]
  queries: SearchTopRow[]
  pages: SearchTopRow[]
}

const EMPTY: SearchTotals = { clicks: 0, impressions: 0, ctr: null, position: null }

const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

const totalsOf = (r: { clicks: number; impressions: number; weighted: number }): SearchTotals => ({
  clicks: Number(r.clicks),
  impressions: Number(r.impressions),
  ctr: Number(r.impressions) > 0 ? Number(r.clicks) / Number(r.impressions) : null,
  position: Number(r.impressions) > 0 ? Number(r.weighted) / Number(r.impressions) : null,
})

const SUMS = `sum(metrics['clicks']) AS clicks,
  sum(metrics['impressions']) AS impressions,
  sum(metrics['position'] * metrics['impressions']) AS weighted`

/** The last `days` days with numbers for these sites, against the days before, with the top rows. */
export async function searchConsoleSummary(
  client: ClickHouseClient,
  orgId: string,
  siteIds: string[],
  days = 28,
  top = 10,
): Promise<SearchSummary> {
  const none: SearchSummary = {
    through: null,
    from: null,
    days,
    period: EMPTY,
    before: EMPTY,
    daily: [],
    queries: [],
    pages: [],
  }
  if (siteIds.length === 0) return none
  const last = await client.query({
    query: `SELECT toString(max(date)) AS through, count() AS n FROM store_rows
      WHERE org_id = {org:UUID} AND app_id IN {apps:Array(String)} AND report = 'search_days'`,
    query_params: { org: orgId, apps: siteIds },
    format: 'JSONEachRow',
  })
  const [found] = await last.json<{ through: string; n: string }>()
  if (!found || Number(found.n) === 0) return none
  const through = found.through
  const from = addDays(through, -(days - 1))
  const params = (reports: string[], a: string, b: string) => ({
    org: orgId,
    apps: siteIds,
    reports,
    from: a,
    to: b,
  })

  const [daily, before, queries, pages] = await Promise.all([
    client
      .query({
        query: `SELECT toString(date) AS day, ${SUMS} ${LATEST_STORE_ROWS} GROUP BY date ORDER BY date`,
        query_params: params(['search_days'], from, through),
        format: 'JSONEachRow',
      })
      .then((r) =>
        r.json<{ day: string; clicks: number; impressions: number; weighted: number }>(),
      ),
    client
      .query({
        query: `SELECT ${SUMS} ${LATEST_STORE_ROWS}`,
        query_params: params(['search_days'], addDays(from, -days), addDays(from, -1)),
        format: 'JSONEachRow',
      })
      .then((r) => r.json<{ clicks: number; impressions: number; weighted: number }>()),
    ...(['query', 'page'] as const).map((dimension) =>
      client
        .query({
          query: `SELECT dims[{dim:String}] AS key, ${SUMS} ${LATEST_STORE_ROWS}
            GROUP BY key ORDER BY clicks DESC, impressions DESC, key LIMIT {top:UInt32}`,
          query_params: {
            ...params([dimension === 'query' ? 'search_queries' : 'search_pages'], from, through),
            dim: dimension,
            top,
          },
          format: 'JSONEachRow',
        })
        .then((r) =>
          r.json<{ key: string; clicks: number; impressions: number; weighted: number }>(),
        ),
    ),
  ])
  const sum = daily.reduce(
    (s, d) => ({
      clicks: s.clicks + Number(d.clicks),
      impressions: s.impressions + Number(d.impressions),
      weighted: s.weighted + Number(d.weighted),
    }),
    { clicks: 0, impressions: 0, weighted: 0 },
  )
  return {
    through,
    from,
    days,
    period: totalsOf(sum),
    before: before[0] ? totalsOf(before[0]) : EMPTY,
    daily: daily.map((d) => ({
      day: d.day,
      clicks: Number(d.clicks),
      impressions: Number(d.impressions),
    })),
    queries: (queries ?? []).map((q) => ({ key: q.key, ...totalsOf(q) })),
    pages: (pages ?? []).map((p) => ({ key: p.key, ...totalsOf(p) })),
  }
}
