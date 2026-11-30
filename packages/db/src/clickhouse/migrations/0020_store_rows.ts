import type { ClickHouseMigration } from '../migrate'

/**
 * Every row of every app store report file Octadash downloads (App Store
 * Connect analytics), as it came: `dims` holds each text column by its name,
 * `metrics` the numbers. Kept for good, also rows no screen reads yet.
 *
 * A delivery (`instance`, made on `processing_date`) can bring past days
 * again; for a report and day, the newest delivery replaces the older ones,
 * so screens read only the rows of the newest delivery of each day and never
 * add two (Apple's rule). Older deliveries stay as the record of what came.
 * Reading the same file again replaces its rows (same instance and row).
 */
export const migration: ClickHouseMigration = {
  name: '0020_store_rows',
  statements: [
    `CREATE TABLE IF NOT EXISTS store_rows (
      org_id UUID,
      connection_id UUID,
      app_id String,
      report LowCardinality(String),
      category LowCardinality(String),
      instance String,
      processing_date Date,
      date Date,
      row UInt32,
      dims Map(String, String) CODEC(ZSTD(3)),
      metrics Map(String, Float64),
      imported_at DateTime64(3, 'UTC')
    )
    ENGINE = ReplacingMergeTree(imported_at)
    PARTITION BY toYYYYMM(date)
    ORDER BY (org_id, app_id, report, date, instance, row)`,
  ],
}
