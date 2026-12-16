import type { ClickHouseMigration } from '../migrate'

/**
 * The tables continuous export reads (see EXPORT_KINDS).
 */
const TABLES = [
  'events',
  'errors',
  'logs',
  'spans',
  'metrics',
  'uptime_checks',
  'ai_calls',
  'usage_costs',
  'payments',
] as const

/**
 * When Octadash wrote each row, set by the insert itself (not by an app's
 * clock, and not when the ingest received it: a busy queue can hold rows for
 * minutes). Continuous export follows this column, so a row that arrives late,
 * with an old timestamp (a phone that was offline, a backfill), is still sent.
 * Rows from before this migration read as 1970 and are never sent by a
 * continuous export, which starts when it is made; the one-off export covers
 * the past. The default is a constant on purpose: ClickHouse computes the
 * default of a part written before the column existed on every read, so
 * `now64()` would make all old rows look new. The minmax index lets the
 * export skip every part written before its last run.
 */
export const migration: ClickHouseMigration = {
  name: '0024_inserted_at',
  statements: TABLES.flatMap((table) => [
    `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS inserted_at DateTime64(3, 'UTC') DEFAULT toDateTime64(0, 3, 'UTC')`,
    `ALTER TABLE ${table} ADD INDEX IF NOT EXISTS inserted_at_minmax inserted_at TYPE minmax GRANULARITY 1`,
  ]),
}
