import type { ClickHouseClient } from '@clickhouse/client'
import { stamped } from './inserted'
import { trimRetention } from './trim'

/** One row of the `events` table, as the ingest queues it and the worker writes it. */
export interface EventRow {
  org_id: string
  project_id: string
  /** NO_SOURCE for a product key from before sources. */
  source_id: string
  uuid: string
  /** UTC, "2026-11-28 12:00:00.000". */
  timestamp: string
  received_at: string
  event: string
  distinct_id: string
  session_id: string
  /** JSON object as a string. */
  properties: string
  /** Daily hash, without cookies. Empty when the request carried no address or browser. */
  visitor_id?: string
  path?: string
  host?: string
  referrer_host?: string
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  browser?: string
  os?: string
  device?: string
  country?: string
  is_bot?: number
  /** Days the product keeps it, stamped by the worker; 395 when left out. */
  retention_days?: number
}

/** `source_id` of events sent with a product key from before sources. */
export const NO_SOURCE = '00000000-0000-0000-0000-000000000000'

/** ClickHouse DateTime64(3) text for a date, in UTC. */
export function toClickHouseTime(date: Date): string {
  return date.toISOString().replace('T', ' ').replace('Z', '')
}

/**
 * Writes rows in one insert. `token` deduplicates a retried batch: ClickHouse
 * ignores an insert whose token it has seen in the last 1000 inserts.
 */
export async function insertEvents(client: ClickHouseClient, rows: EventRow[], token?: string) {
  if (rows.length === 0) return
  await client.insert({
    table: 'events',
    values: stamped(rows),
    format: 'JSONEachRow',
    clickhouse_settings: token ? { insert_deduplication_token: token } : {},
  })
}

/**
 * Shortens what a product keeps of its events, which Traffic and Product
 * usage read (see `trimRetention`).
 */
export async function trimEvents(
  client: ClickHouseClient,
  orgId: string,
  projectId: string,
  days: number,
) {
  // Person profiles follow the events they came with.
  await trimRetention(client, 'events', orgId, projectId, days)
  await trimRetention(client, 'person_updates', orgId, projectId, days)
}
