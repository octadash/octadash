import type { ClickHouseMigration } from '../migrate'

/**
 * Person profiles, for products that turned them on (off by default). One row
 * per person per batch the ingest took, only when something changed: the
 * properties the app set (`$set`, later wins) or set once (`$set_once`, first
 * wins), each value as JSON text. A profile is these rows merged when read.
 * `person` is the same hash as `events.distinct_id`; `app_id` is the id the app
 * sent, empty when it looked like an e-mail or a document. Rows follow the
 * product's usage retention, like its events.
 */
export const migration: ClickHouseMigration = {
  name: '0024_person_updates',
  statements: [
    `CREATE TABLE IF NOT EXISTS person_updates (
      org_id UUID,
      project_id UUID,
      person String,
      app_id String,
      at DateTime64(3, 'UTC'),
      first_at DateTime64(3, 'UTC'),
      set Map(String, String) CODEC(ZSTD(3)),
      set_once Map(String, String) CODEC(ZSTD(3)),
      retention_days UInt16 DEFAULT 395
    )
    ENGINE = MergeTree
    PARTITION BY toYYYYMM(at)
    ORDER BY (org_id, project_id, person, at)
    TTL toDateTime(at) + toIntervalDay(retention_days)
    SETTINGS ttl_only_drop_parts = 0, non_replicated_deduplication_window = 1000`,
  ],
}
