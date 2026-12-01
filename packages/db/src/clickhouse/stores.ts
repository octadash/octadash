import type { ClickHouseClient } from './client'

/** One row of a store report, as kept. */
export interface StoreRowInput {
  org_id: string
  connection_id: string
  app_id: string
  report: string
  category: string
  instance: string
  processing_date: string
  date: string
  row: number
  dims: Record<string, string>
  metrics: Record<string, number>
  imported_at: string
}

export async function insertStoreRows(client: ClickHouseClient, rows: StoreRowInput[]) {
  for (let i = 0; i < rows.length; i += 5000)
    await client.insert({
      table: 'store_rows',
      values: rows.slice(i, i + 5000),
      format: 'JSONEachRow',
    })
}

/** Every row read from an account goes with it. */
export async function deleteStoreRows(
  client: ClickHouseClient,
  orgId: string,
  connectionId: string,
) {
  await client.command({
    query: `ALTER TABLE store_rows DELETE WHERE org_id = {org:UUID} AND connection_id = {connection:UUID}`,
    query_params: { org: orgId, connection: connectionId },
  })
}

export interface StoreScope {
  orgId: string
  appIds: string[]
  /** First and last day, both included ("2026-11-01"). */
  from: string
  to: string
}

/** The report names kept for these apps ("App Sessions Standard"), to pick from. */
export async function storeReportNames(
  client: ClickHouseClient,
  orgId: string,
  appIds: string[],
): Promise<string[]> {
  if (appIds.length === 0) return []
  const result = await client.query({
    query: `SELECT DISTINCT report FROM store_rows
      WHERE org_id = {org:UUID} AND app_id IN {apps:Array(String)}`,
    query_params: { org: orgId, apps: appIds },
    format: 'JSONEachRow',
  })
  return (await result.json<{ report: string }>()).map((r) => r.report).sort()
}

/**
 * The rows that count: for each app, report and day, only those of the
 * newest delivery (Apple: a newer delivery replaces the day, never add both).
 */
export const LATEST_STORE_ROWS = `
  FROM store_rows FINAL
  WHERE org_id = {org:UUID} AND app_id IN {apps:Array(String)}
    AND report IN {reports:Array(String)}
    AND date BETWEEN {from:Date} AND {to:Date}
    AND (app_id, report, date, instance) IN (
      SELECT app_id, report, date, argMax(instance, (processing_date, instance))
      FROM store_rows
      WHERE org_id = {org:UUID} AND app_id IN {apps:Array(String)}
        AND report IN {reports:Array(String)}
        AND date BETWEEN {from:Date} AND {to:Date}
      GROUP BY app_id, report, date
    )`

/** Which report each number is read from; '' when the store has not made it yet. */
export interface StoreReportPick {
  engagement: string
  downloads: string
  sessions: string
  installs: string
  crashes: string
}

export interface StoreDay {
  day: string
  impressions: number
  pageViews: number
  firstDownloads: number
  redownloads: number
  sessions: number
  /** Seconds, all sessions together. */
  sessionSeconds: number
  /** Devices that opened the app, added over its versions. */
  activeDevices: number
  crashes: number
  installs: number
  deletions: number
}

export const storeScopeParams = (scope: StoreScope) => ({
  org: scope.orgId,
  apps: scope.appIds,
  from: scope.from,
  to: scope.to,
})

/** The store's numbers per day. */
export async function storeDays(
  client: ClickHouseClient,
  scope: StoreScope,
  pick: StoreReportPick,
): Promise<StoreDay[]> {
  const reports = Object.values(pick).filter(Boolean)
  if (scope.appIds.length === 0 || reports.length === 0) return []
  const result = await client.query({
    query: `
      SELECT
        toString(date) AS day,
        sumIf(metrics['Counts'], report = {eng:String} AND lower(dims['Event']) = 'impression') AS impressions,
        sumIf(metrics['Counts'], report = {eng:String} AND lower(dims['Event']) = 'page view') AS page_views,
        sumIf(metrics['Counts'], report = {dl:String} AND lower(dims['Download Type']) = 'first-time download') AS first_downloads,
        sumIf(metrics['Counts'], report = {dl:String} AND lower(dims['Download Type']) = 'redownload') AS redownloads,
        sumIf(metrics['Sessions'], report = {ses:String}) AS sessions,
        sumIf(metrics['Total Session Duration'], report = {ses:String}) AS session_seconds,
        sumIf(metrics['Unique Devices'], report = {ses:String}) AS active_devices,
        sumIf(metrics['Crashes'], report = {cr:String}) AS crashes,
        sumIf(metrics['Counts'], report = {ins:String} AND lower(dims['Event']) = 'install') AS installs,
        sumIf(metrics['Counts'], report = {ins:String} AND lower(dims['Event']) = 'delete') AS deletions
      ${LATEST_STORE_ROWS}
      GROUP BY day
      ORDER BY day`,
    query_params: {
      ...storeScopeParams(scope),
      reports,
      eng: pick.engagement,
      dl: pick.downloads,
      ses: pick.sessions,
      cr: pick.crashes,
      ins: pick.installs,
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string>>()
  return rows.map((r) => ({
    day: String(r.day),
    impressions: Number(r.impressions),
    pageViews: Number(r.page_views),
    firstDownloads: Number(r.first_downloads),
    redownloads: Number(r.redownloads),
    sessions: Number(r.sessions),
    sessionSeconds: Number(r.session_seconds),
    activeDevices: Number(r.active_devices),
    crashes: Number(r.crashes),
    installs: Number(r.installs),
    deletions: Number(r.deletions),
  }))
}

export interface StoreBreakdownRow {
  value: string
  /** The first metric asked, then the others in order. */
  totals: number[]
}

/**
 * One report split by one of its columns ("Territory", "Source Type", "App
 * Version"): the sum of each metric asked, biggest first. `only` keeps the
 * rows whose column has one of these values (compared in lower case: Apple
 * says values are not case sensitive).
 */
export async function storeBreakdown(
  client: ClickHouseClient,
  scope: StoreScope,
  input: {
    report: string
    by: string
    metrics: string[]
    only?: { column: string; values: string[] }
    limit?: number
  },
): Promise<StoreBreakdownRow[]> {
  if (scope.appIds.length === 0 || !input.report || input.metrics.length === 0) return []
  const sums = input.metrics.map((_, i) => `sum(metrics[{m${i}:String}]) AS t${i}`).join(', ')
  const result = await client.query({
    query: `
      SELECT dims[{by:String}] AS value, ${sums}
      ${LATEST_STORE_ROWS}
      ${input.only ? 'AND lower(dims[{onlyColumn:String}]) IN {onlyValues:Array(String)}' : ''}
      GROUP BY value
      ORDER BY t0 DESC, value
      LIMIT {limit:UInt32}`,
    query_params: {
      ...storeScopeParams(scope),
      reports: [input.report],
      by: input.by,
      ...Object.fromEntries(input.metrics.map((m, i) => [`m${i}`, m])),
      ...(input.only
        ? {
            onlyColumn: input.only.column,
            onlyValues: input.only.values.map((v) => v.toLowerCase()),
          }
        : {}),
      limit: input.limit ?? 20,
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string>>()
  return rows.map((r) => ({
    value: String(r.value ?? ''),
    totals: input.metrics.map((_, i) => Number(r[`t${i}`] ?? 0)),
  }))
}
