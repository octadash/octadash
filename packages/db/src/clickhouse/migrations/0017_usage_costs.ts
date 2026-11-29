import type { ClickHouseMigration } from '../migrate'

/**
 * Costs an app reports itself, one row per `$cost` event: what it paid a
 * provider that is not a model call (a map load, a phone minute, a WhatsApp
 * conversation, a search API request). `amount_micros` is in millionths of
 * `currency`, as the app sent it, so a US$ 0,000123 request stays exact.
 * `customer` is the app's customer (an account, a company, the gateway's
 * customer id) and is also added to `ai_calls`, so cost per customer adds
 * both. `tags` keeps the event's other properties (a mission, a feature). The
 * event itself stays in `events` too.
 */
export const migration: ClickHouseMigration = {
  name: '0017_usage_costs',
  statements: [
    `CREATE TABLE IF NOT EXISTS usage_costs (
      org_id UUID,
      project_id UUID,
      source_id UUID,
      timestamp DateTime64(3, 'UTC'),
      provider LowCardinality(String),
      item LowCardinality(String),
      quantity Float64,
      unit LowCardinality(String),
      amount_micros Int64,
      currency LowCardinality(String),
      customer String,
      tags Map(LowCardinality(String), String) CODEC(ZSTD(3)),
      event_uuid String,
      retention_days UInt16 DEFAULT 395
    )
    ENGINE = MergeTree
    PARTITION BY toYYYYMM(timestamp)
    ORDER BY (org_id, project_id, timestamp)
    TTL toDateTime(timestamp) + toIntervalDay(retention_days)
    SETTINGS ttl_only_drop_parts = 0, non_replicated_deduplication_window = 1000`,
    `ALTER TABLE ai_calls ADD COLUMN IF NOT EXISTS customer String DEFAULT ''`,
  ],
}
