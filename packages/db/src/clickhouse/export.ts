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
    query: `
      SELECT
        transform(toString(project_id), {ids:Array(String)}, {slugs:Array(String)}, '') AS product,
        * EXCEPT (org_id)
      FROM ${table}
      WHERE org_id = {org:UUID}
        ${request.projectIds ? 'AND project_id IN {projects:Array(UUID)}' : ''}
        AND ${time} >= {from:DateTime64(3, 'UTC')}
        AND ${time} < {to:DateTime64(3, 'UTC')}
      ORDER BY ${time}
      FORMAT ${request.format === 'csv' ? 'CSVWithNames' : 'JSONEachRow'}`,
    query_params: {
      org: request.orgId,
      projects: request.projectIds ?? [],
      ids: request.products.map((p) => p.id),
      slugs: request.products.map((p) => p.slug),
      from: toClickHouseTime(request.from),
      to: toClickHouseTime(request.to),
    },
    clickhouse_settings: {
      max_bytes_before_external_sort: '1000000000',
      output_format_json_quote_64bit_integers: 0,
      date_time_output_format: 'iso',
    },
  })
  return result.stream
}
