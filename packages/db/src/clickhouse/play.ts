import type { ClickHouseClient } from './client'
import { LATEST_STORE_ROWS, type StoreScope, storeScopeParams } from './stores'

/**
 * Google Play, read from `store_rows`: the reports are named by the bucket
 * file they came from ("installs_overview" for installs_<app>_<month>_overview.csv)
 * and by the vitals metric set. Column names are matched in lower case, so
 * a capital letter Google changes does not blank a number.
 */
export const PLAY_REPORTS = {
  /** Store listing visitors and acquisitions by country: the funnel. */
  funnel: 'store_performance_country',
  sources: 'store_performance_traffic_source',
  installs: 'installs_overview',
  installsByVersion: 'installs_app_version',
  crashes: 'crashes_overview',
  crashesByVersion: 'crashes_app_version',
  ratings: 'ratings_overview',
  reviews: 'reviews',
  crashRate: 'vitals_crash_rate',
  crashRateByVersion: 'vitals_crash_rate_version',
  anrRate: 'vitals_anr_rate',
  anrRateByVersion: 'vitals_anr_rate_version',
  issues: 'vitals_issues',
} as const

/** The sum of the metrics named so (lower case, a constant of this file). */
const m = (name: string) =>
  `arraySum(mapValues(mapFilter((k, v) -> lower(k) = '${name}', metrics)))`
/** Whether a row has that metric. */
const has = (name: string) => `arrayExists(k -> lower(k) = '${name}', mapKeys(metrics))`
/** The first of these text columns a row has. */
const dim = (names: string[]) =>
  `arrayStringConcat(arraySlice(mapValues(mapFilter((k, v) -> lower(k) IN (${names
    .map((n) => `'${n}'`)
    .join(', ')}), dims)), 1, 1))`
/** Devices with the app installed: Google renamed this column twice. */
const ACTIVE = `if(${has('active device installs')}, ${m('active device installs')}, if(${has('installs on active devices')}, ${m('installs on active devices')}, ${m('current device installs')}))`

export interface PlayDay {
  day: string
  visitors: number
  acquisitions: number
  installs: number
  uninstalls: number
  /** Devices with the app on that day (a level, not added over days). */
  activeDevices: number
  crashes: number
  anrs: number
  /** The average of all ratings so far, on that day; null when Google gave none. */
  rating: number | null
  /** Vitals: users of the day and the share who saw a crash or an ANR (0 to 1). */
  vitalsUsers: number
  crashRate: number | null
  anrRate: number | null
  reviews: number
  stars: number
}

const reportsOf = (...names: string[]) => names

/** Google Play by day, every app of the scope together. */
export async function playDays(client: ClickHouseClient, scope: StoreScope): Promise<PlayDay[]> {
  if (scope.appIds.length === 0) return []
  const r = PLAY_REPORTS
  const result = await client.query({
    query: `
      SELECT
        toString(date) AS day,
        sumIf(${m('store listing visitors')}, report = {funnel:String}) AS visitors,
        sumIf(${m('store listing acquisitions')}, report = {funnel:String}) AS acquisitions,
        sumIf(${m('daily device installs')}, report = {installs:String}) AS installs,
        sumIf(${m('daily device uninstalls')}, report = {installs:String}) AS uninstalls,
        sumIf(${ACTIVE}, report = {installs:String}) AS active,
        sumIf(${m('daily crashes')}, report = {crashes:String}) AS crashes,
        sumIf(${m('daily anrs')}, report = {crashes:String}) AS anrs,
        avgIf(${m('total average rating')}, report = {ratings:String} AND ${has('total average rating')}) AS rating,
        countIf(report = {ratings:String} AND ${has('total average rating')}) AS rated,
        sumIf(${m('distinctusers')}, report = {crashRate:String}) AS crash_users,
        sumIf(${m('crashrate')} * ${m('distinctusers')}, report = {crashRate:String}) AS crash_weighted,
        sumIf(${m('distinctusers')}, report = {anrRate:String}) AS anr_users,
        sumIf(${m('anrrate')} * ${m('distinctusers')}, report = {anrRate:String}) AS anr_weighted,
        countIf(report = {reviews:String}) AS reviews,
        sumIf(${m('star rating')}, report = {reviews:String}) AS stars
      ${LATEST_STORE_ROWS}
      GROUP BY day
      ORDER BY day`,
    query_params: {
      ...storeScopeParams(scope),
      reports: reportsOf(
        r.funnel,
        r.installs,
        r.crashes,
        r.ratings,
        r.crashRate,
        r.anrRate,
        r.reviews,
      ),
      funnel: r.funnel,
      installs: r.installs,
      crashes: r.crashes,
      ratings: r.ratings,
      crashRate: r.crashRate,
      anrRate: r.anrRate,
      reviews: r.reviews,
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string | number>>()
  return rows.map((row) => {
    const crashUsers = Number(row.crash_users)
    const anrUsers = Number(row.anr_users)
    return {
      day: String(row.day),
      visitors: Number(row.visitors),
      acquisitions: Number(row.acquisitions),
      installs: Number(row.installs),
      uninstalls: Number(row.uninstalls),
      activeDevices: Number(row.active),
      crashes: Number(row.crashes),
      anrs: Number(row.anrs),
      rating: Number(row.rated) > 0 ? Number(row.rating) : null,
      vitalsUsers: Math.max(crashUsers, anrUsers),
      crashRate: crashUsers > 0 ? Number(row.crash_weighted) / crashUsers : null,
      anrRate: anrUsers > 0 ? Number(row.anr_weighted) / anrUsers : null,
      reviews: Number(row.reviews),
      stars: Number(row.stars),
    }
  })
}

export interface PlayBreakdownRow {
  value: string
  visitors: number
  acquisitions: number
}

/** Store listing visitors and acquisitions by country or by traffic source, most acquisitions first. */
export async function playBreakdown(
  client: ClickHouseClient,
  scope: StoreScope,
  by: 'country' | 'source',
  limit = 20,
): Promise<PlayBreakdownRow[]> {
  if (scope.appIds.length === 0) return []
  const report = by === 'country' ? PLAY_REPORTS.funnel : PLAY_REPORTS.sources
  const column = by === 'country' ? dim(['country/region', 'country']) : dim(['traffic source'])
  const result = await client.query({
    query: `
      SELECT ${column} AS value,
        sum(${m('store listing visitors')}) AS visitors,
        sum(${m('store listing acquisitions')}) AS acquisitions
      ${LATEST_STORE_ROWS}
      GROUP BY value
      ORDER BY acquisitions DESC, visitors DESC, value
      LIMIT {limit:UInt32}`,
    query_params: { ...storeScopeParams(scope), reports: [report], limit },
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string | number>>()
  return rows.map((r) => ({
    value: String(r.value ?? ''),
    visitors: Number(r.visitors),
    acquisitions: Number(r.acquisitions),
  }))
}

export interface PlayVersion {
  /** The version code. */
  version: string
  installs: number
  uninstalls: number
  /** Devices with this version on the last day with data. */
  activeDevices: number
  crashes: number
  anrs: number
  /** Vitals over the period, weighted by each day's users (0 to 1); null without vitals. */
  crashRate: number | null
  anrRate: number | null
  /** Vitals users per day, on average. */
  users: number
}

/** Installs, crashes and vitals by app version code, newest first. */
export async function playVersions(
  client: ClickHouseClient,
  scope: StoreScope,
  limit = 30,
): Promise<PlayVersion[]> {
  if (scope.appIds.length === 0) return []
  const r = PLAY_REPORTS
  const version = dim(['app version code', 'versioncode'])
  const result = await client.query({
    query: `
      SELECT ${version} AS version,
        sumIf(${m('daily device installs')}, report = {iv:String}) AS installs,
        sumIf(${m('daily device uninstalls')}, report = {iv:String}) AS uninstalls,
        argMaxIf(${ACTIVE}, date, report = {iv:String}) AS active,
        sumIf(${m('daily crashes')}, report = {cv:String}) AS crashes,
        sumIf(${m('daily anrs')}, report = {cv:String}) AS anrs,
        sumIf(${m('distinctusers')}, report = {crv:String}) AS crash_users,
        sumIf(${m('crashrate')} * ${m('distinctusers')}, report = {crv:String}) AS crash_weighted,
        sumIf(${m('distinctusers')}, report = {arv:String}) AS anr_users,
        sumIf(${m('anrrate')} * ${m('distinctusers')}, report = {arv:String}) AS anr_weighted,
        uniqExactIf(date, report = {crv:String}) AS crash_days
      ${LATEST_STORE_ROWS}
      GROUP BY version
      HAVING version != ''
      ORDER BY toUInt64OrZero(version) DESC, version DESC
      LIMIT {limit:UInt32}`,
    query_params: {
      ...storeScopeParams(scope),
      reports: reportsOf(
        r.installsByVersion,
        r.crashesByVersion,
        r.crashRateByVersion,
        r.anrRateByVersion,
      ),
      iv: r.installsByVersion,
      cv: r.crashesByVersion,
      crv: r.crashRateByVersion,
      arv: r.anrRateByVersion,
      limit,
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string | number>>()
  return rows.map((row) => {
    const crashUsers = Number(row.crash_users)
    const anrUsers = Number(row.anr_users)
    const days = Number(row.crash_days)
    return {
      version: String(row.version),
      installs: Number(row.installs),
      uninstalls: Number(row.uninstalls),
      activeDevices: Number(row.active),
      crashes: Number(row.crashes),
      anrs: Number(row.anrs),
      crashRate: crashUsers > 0 ? Number(row.crash_weighted) / crashUsers : null,
      anrRate: anrUsers > 0 ? Number(row.anr_weighted) / anrUsers : null,
      users: days > 0 ? Math.round(crashUsers / days) : 0,
    }
  })
}

export interface PlayReview {
  appId: string
  /** ISO time it was written. */
  at: string
  stars: number
  title: string
  text: string
  language: string
  version: string
  device: string
  reply: string
  link: string
}

/** The newest reviews of the period. */
export async function playReviews(
  client: ClickHouseClient,
  scope: StoreScope,
  limit = 20,
): Promise<PlayReview[]> {
  if (scope.appIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT app_id,
        ${dim(['review submit date and time'])} AS at,
        ${m('star rating')} AS stars,
        ${dim(['review title'])} AS title,
        ${dim(['review text'])} AS text,
        ${dim(['reviewer language'])} AS language,
        ${dim(['app version name', 'app version code'])} AS version,
        ${dim(['device'])} AS device,
        ${dim(['developer reply text'])} AS reply,
        ${dim(['review link'])} AS link
      ${LATEST_STORE_ROWS}
      ORDER BY at DESC
      LIMIT {limit:UInt32}`,
    query_params: { ...storeScopeParams(scope), reports: [PLAY_REPORTS.reviews], limit },
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string | number>>()
  return rows.map((r) => ({
    appId: String(r.app_id),
    at: String(r.at),
    stars: Number(r.stars),
    title: String(r.title ?? ''),
    text: String(r.text ?? ''),
    language: String(r.language ?? ''),
    version: String(r.version ?? ''),
    device: String(r.device ?? ''),
    reply: String(r.reply ?? ''),
    link: String(r.link ?? ''),
  }))
}

export interface PlayIssue {
  appId: string
  type: string
  cause: string
  location: string
  errorReports: number
  users: number
  firstVersion: string
  lastVersion: string
  link: string
  /** The day of the snapshot it comes from. */
  day: string
}

/** The top crash and ANR issues of the newest snapshot in the period, most reports first. */
export async function playIssues(
  client: ClickHouseClient,
  scope: StoreScope,
  limit = 10,
): Promise<PlayIssue[]> {
  if (scope.appIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT app_id, toString(date) AS day,
        dims['type'] AS type, dims['cause'] AS cause, dims['location'] AS location,
        dims['firstVersion'] AS first_version, dims['lastVersion'] AS last_version,
        dims['link'] AS link,
        metrics['errorReports'] AS reports, metrics['users'] AS users
      ${LATEST_STORE_ROWS}
        AND (app_id, date) IN (
          SELECT app_id, max(date) FROM store_rows
          WHERE org_id = {org:UUID} AND app_id IN {apps:Array(String)}
            AND report IN {reports:Array(String)}
            AND date BETWEEN {from:Date} AND {to:Date}
          GROUP BY app_id
        )
      ORDER BY reports DESC
      LIMIT {limit:UInt32}`,
    query_params: { ...storeScopeParams(scope), reports: [PLAY_REPORTS.issues], limit },
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string | number>>()
  return rows.map((r) => ({
    appId: String(r.app_id),
    type: String(r.type ?? ''),
    cause: String(r.cause ?? ''),
    location: String(r.location ?? ''),
    errorReports: Number(r.reports),
    users: Number(r.users),
    firstVersion: String(r.first_version ?? ''),
    lastVersion: String(r.last_version ?? ''),
    link: String(r.link ?? ''),
    day: String(r.day),
  }))
}
