import type { Readable } from 'node:stream'
import type { ClickHouseClient } from '@clickhouse/client'
import type { TokenResource } from '../token-scopes'
import { toClickHouseTime } from './events'

/**
 * What can be exported, raw, as Octadash keeps it: each kind is one ClickHouse
 * table, read for one organization and period, and the permission an API
 * token needs for it (any one of `needs`). The panel's members can export
 * every kind; the panel shows it all to them already.
 */
export const EXPORT_KINDS = {
  events: { table: 'events', time: 'timestamp', needs: ['usage', 'traffic'] },
  errors: { table: 'errors', time: 'timestamp', needs: ['errors'] },
  logs: { table: 'logs', time: 'timestamp', needs: ['logs'] },
  spans: { table: 'spans', time: 'timestamp', needs: ['logs'] },
  metrics: { table: 'metrics', time: 'timestamp', needs: ['logs'] },
  uptime_checks: { table: 'uptime_checks', time: 'timestamp', needs: ['monitors'] },
  ai_calls: { table: 'ai_calls', time: 'timestamp', needs: ['costs'] },
  usage_costs: { table: 'usage_costs', time: 'timestamp', needs: ['costs'] },
  payments: { table: 'payments', time: 'at', needs: ['money'] },
} as const satisfies Record<string, { table: string; time: string; needs: TokenResource[] }>

export type ExportKind = keyof typeof EXPORT_KINDS
export const EXPORT_FORMATS = ['csv', 'ndjson'] as const
export type ExportFormat = (typeof EXPORT_FORMATS)[number]

export function isExportKind(value: string): value is ExportKind {
  return Object.hasOwn(EXPORT_KINDS, value)
}

export interface ExportRequest {
  orgId: string
  kind: ExportKind
  /** Every product of the organization, with their slugs for the `product` column. */
  products: { id: string; slug: string }[]
  /** Only these products; null for all. */
  projectIds: string[] | null
  from: Date
  to: Date
  format: ExportFormat
}

/** What every export reads: the product's slug first, then the stored fields. */
function selectRows(table: string, projects: boolean, where: string, order: string, csv: boolean) {
  return `
      SELECT
        transform(toString(project_id), {ids:Array(String)}, {slugs:Array(String)}, '') AS product,
        * EXCEPT (org_id)
      FROM ${table}
      WHERE org_id = {org:UUID}
        ${projects ? 'AND project_id IN {projects:Array(UUID)}' : ''}
        AND ${where}
      ORDER BY ${order}
      FORMAT ${csv ? 'CSVWithNames' : 'JSONEachRow'}`
}

const OUTPUT_SETTINGS = {
  max_bytes_before_external_sort: '1000000000',
  output_format_json_quote_64bit_integers: 0,
  date_time_output_format: 'iso',
} as const

/**
 * The rows of one kind, oldest first, streamed from ClickHouse as CSV (with a
 * header) or one JSON object per line. The first column is the product's
 * slug; the organization id is left out. A big export spills its sort to disk
 * instead of failing.
 */
export async function exportRows(
  client: ClickHouseClient,
  request: ExportRequest,
): Promise<Readable> {
  const { table, time } = EXPORT_KINDS[request.kind]
  const result = await client.exec({
    query: selectRows(
      table,
      Boolean(request.projectIds),
      `${time} >= {from:DateTime64(3, 'UTC')} AND ${time} < {to:DateTime64(3, 'UTC')}`,
      time,
      request.format === 'csv',
    ),
    query_params: {
      org: request.orgId,
      projects: request.projectIds ?? [],
      ids: request.products.map((p) => p.id),
      slugs: request.products.map((p) => p.slug),
      from: toClickHouseTime(request.from),
      to: toClickHouseTime(request.to),
    },
    clickhouse_settings: OUTPUT_SETTINGS,
  })
  return result.stream
}

/**
 * Continuous export follows `inserted_at` (migration 0024): positions are its
 * text, "2026-12-16 03:00:00.123", exactly as ClickHouse stores it, so a
 * position never loses a millisecond on the way through JavaScript.
 */
export interface WrittenScope {
  orgId: string
  kind: ExportKind
  /** Only these products; null for all. */
  projectIds: string[] | null
  /** Exclusive: what was sent last. */
  after: string
  /** Inclusive. */
  until: string
}

/** One insert's worth of rows: they share their `inserted_at`. */
export interface WrittenGroup {
  at: string
  rows: number
}

/**
 * The inserts written after `after` and up to `until`, oldest first, with how
 * many rows of this organization each holds. A batch never splits an insert,
 * so a position is always an insert's time and nothing is skipped or sent
 * twice when a batch ends.
 */
export async function writtenGroups(
  client: ClickHouseClient,
  scope: WrittenScope,
  limit = 10_000,
): Promise<WrittenGroup[]> {
  const { table } = EXPORT_KINDS[scope.kind]
  const result = await client.query({
    query: `
      SELECT toString(inserted_at) AS at, count() AS rows
      FROM ${table}
      WHERE org_id = {org:UUID}
        ${scope.projectIds ? 'AND project_id IN {projects:Array(UUID)}' : ''}
        AND inserted_at > {after:DateTime64(3, 'UTC')}
        AND inserted_at <= {until:DateTime64(3, 'UTC')}
      GROUP BY inserted_at
      ORDER BY inserted_at
      LIMIT {limit:UInt32}`,
    query_params: {
      org: scope.orgId,
      projects: scope.projectIds ?? [],
      after: scope.after,
      until: scope.until,
      limit,
    },
    format: 'JSONEachRow',
    clickhouse_settings: { output_format_json_quote_64bit_integers: 0 },
  })
  return result.json<WrittenGroup>()
}

/** The rows written after `after` and up to `until`, in the order they were written. */
export async function exportWritten(
  client: ClickHouseClient,
  scope: WrittenScope & { products: { id: string; slug: string }[]; format: ExportFormat },
): Promise<Readable> {
  const { table, time } = EXPORT_KINDS[scope.kind]
  const result = await client.exec({
    query: selectRows(
      table,
      Boolean(scope.projectIds),
      `inserted_at > {after:DateTime64(3, 'UTC')} AND inserted_at <= {until:DateTime64(3, 'UTC')}`,
      `inserted_at, ${time}`,
      scope.format === 'csv',
    ),
    query_params: {
      org: scope.orgId,
      projects: scope.projectIds ?? [],
      ids: scope.products.map((p) => p.id),
      slugs: scope.products.map((p) => p.slug),
      after: scope.after,
      until: scope.until,
    },
    clickhouse_settings: OUTPUT_SETTINGS,
  })
  return result.stream
}

/**
 * A backfill (migration 0090) sends the past of one kind oldest first by the
 * kind's own time, from `from`, but only rows written up to `cap`: those
 * written later the continuous export already sent.
 */
export interface BackfillScope {
  orgId: string
  kind: ExportKind
  projectIds: string[] | null
  /** Inclusive: the first time sent. */
  from: string
  /** Exclusive: the last time sent so far. */
  after: string
  /** Inclusive `inserted_at` limit. */
  cap: string
}

function backfillWhere(time: string, projects: boolean) {
  return `org_id = {org:UUID}
        ${projects ? 'AND project_id IN {projects:Array(UUID)}' : ''}
        AND inserted_at <= {cap:DateTime64(3, 'UTC')}
        AND ${time} >= {from:DateTime64(3, 'UTC')}
        AND ${time} > {after:DateTime64(3, 'UTC')}`
}

/**
 * The times still to send, oldest first, with how many rows each holds, read
 * one day at a time from the next row on so a long history is never grouped
 * at once. Empty when nothing is left.
 */
export async function backfillGroups(
  client: ClickHouseClient,
  scope: BackfillScope,
  limit = 10_000,
): Promise<WrittenGroup[]> {
  const { table, time } = EXPORT_KINDS[scope.kind]
  const params = {
    org: scope.orgId,
    projects: scope.projectIds ?? [],
    cap: scope.cap,
    from: scope.from,
    after: scope.after,
    limit,
  }
  const next = await client.query({
    query: `
      SELECT toString(min(${time})) AS at, count() AS rows
      FROM ${table}
      WHERE ${backfillWhere(time, Boolean(scope.projectIds))}`,
    query_params: params,
    format: 'JSONEachRow',
    clickhouse_settings: { output_format_json_quote_64bit_integers: 0 },
  })
  const [first] = await next.json<WrittenGroup>()
  if (!first || first.rows === 0) return []
  const result = await client.query({
    query: `
      SELECT toString(${time}) AS at, count() AS rows
      FROM ${table}
      WHERE ${backfillWhere(time, Boolean(scope.projectIds))}
        AND ${time} < {start:DateTime64(3, 'UTC')} + INTERVAL 1 DAY
      GROUP BY ${time}
      ORDER BY ${time}
      LIMIT {limit:UInt32}`,
    query_params: { ...params, start: first.at },
    format: 'JSONEachRow',
    clickhouse_settings: { output_format_json_quote_64bit_integers: 0 },
  })
  return result.json<WrittenGroup>()
}

/** The rows of a backfill step, up to `upto` (inclusive), oldest first. */
export async function exportBackfill(
  client: ClickHouseClient,
  scope: BackfillScope & {
    upto: string
    products: { id: string; slug: string }[]
    format: ExportFormat
  },
): Promise<Readable> {
  const { table, time } = EXPORT_KINDS[scope.kind]
  const result = await client.exec({
    query: selectRows(
      table,
      Boolean(scope.projectIds),
      `inserted_at <= {cap:DateTime64(3, 'UTC')}
        AND ${time} >= {from:DateTime64(3, 'UTC')}
        AND ${time} > {after:DateTime64(3, 'UTC')}
        AND ${time} <= {upto:DateTime64(3, 'UTC')}`,
      time,
      scope.format === 'csv',
    ),
    query_params: {
      org: scope.orgId,
      projects: scope.projectIds ?? [],
      ids: scope.products.map((p) => p.id),
      slugs: scope.products.map((p) => p.slug),
      cap: scope.cap,
      from: scope.from,
      after: scope.after,
      upto: scope.upto,
    },
    clickhouse_settings: OUTPUT_SETTINGS,
  })
  return result.stream
}
